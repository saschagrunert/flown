/**
 * Main Map Application
 * This is the main entry point that initializes all managers and handles the application lifecycle
 *
 * MapApp owns the map and its life: it creates the map and the handles of
 * its layers, starts the managers, runs the first load, dispatches clicks
 * on the map, fetches the lazy bundles as their controls are first used
 * and takes everything down again in `destroy()`. What needs none of its
 * private state lives next to it: the base style, its fallback and its
 * retries (baseStyle.ts, baseStyleLoader.ts), the saved state put back at
 * start (ui/stateRestore.ts), the flights of a link brought into view
 * (ui/linkedFlights.ts), the start view and Reset view (ui/startView.ts),
 * whether the selection can be replayed
 * (ui/replayButton.ts), the controls that follow the store
 * (ui/appChrome.ts) and what the app says when a lazy bundle cannot be
 * fetched (ui/lazyBundles.ts). Those in ui/ take the app as an argument and
 * use its public state only. For Reset view and Replay the app keeps
 * methods of one line, which the managers and the lazy bundles call.
 */

import type { MapMouseEvent, MapTouchEvent } from "maplibre-gl";
import { AttributionControl, Map as MapLibreMap } from "./utils/maplibre";
import { DataManager } from "./ui/dataManager";
import type { StateManager } from "./ui/stateManager";
import { LayerManager } from "./ui/layerManager";
import { FilterManager } from "./ui/filterManager";
import { PathSelection } from "./ui/pathSelection";
import { AirportManager } from "./ui/airportManager";
import { MapOrientation } from "./ui/mapOrientation";
import { pixelDistance } from "./ui/pathHover";

import { UIToggles } from "./ui/uiToggles";
import {
  followLayerVisibility,
  followSatelliteSwitch,
} from "./ui/layerVisibility";
import { followSelectionHighlight } from "./ui/selectionHighlight";
import { followHeatLegend } from "./ui/heatLegend";
import { followStatsPanel } from "./ui/statsPanel";
import { followTileFailures } from "./ui/tileFailures";
import type { MobileBar } from "./ui/mobileBar";
import { bindActions, failStart, latestPress, showLoading } from "./ui/actions";
import { loadInitialData } from "./appInitializer";
import { logError } from "./utils/logger";
import { dismissToast, RELOAD_ACTION, showToast } from "./utils/toast";
import { domCache } from "./utils/domCache";
import { applyGradientTokens } from "./utils/colors";
import { renderControlIcons } from "./utils/icons";
import {
  DOUBLE_TAP_MS,
  followContextLoss,
  isOnMarker,
  isReplayCameraMove,
  keepMarkerTapsFromZoom,
  KEYED_FIELDS,
  onHandMove,
  stateZoomToMap,
  toBounds,
  toLngLat,
  whenStyleReady,
} from "./utils/mapHelpers";
import { prefersReducedMotion } from "./utils/motion";
import {
  followPhoneLayout,
  isAppleTouch,
  isPhoneLayout,
  TouchClock,
} from "./utils/device";
import { resetSafeArea } from "./utils/safeArea";
import { whenIdle } from "./utils/whenIdle";
import {
  DAY_MAX_FLIGHTS,
  DEFAULT_ZOOM,
  HEATMAP_LAYER_IDS,
  INPUT_EVENTS,
  KEYS_NOT_INPUT,
  MAP_LAYERS,
  MAP_MAX_PITCH,
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
} from "./utils/constants";
import { addDataLayers, AirportLayerHandle, MapLayerHandle } from "./mapLayers";
import {
  AppStore,
  DEFAULT_AIRSPEED_RANGE,
  DEFAULT_ALTITUDE_RANGE,
  defineStoreAccessors,
  isMapHeld,
  type Range,
} from "./state/store";
import { ReplayState } from "./ui/replayState";
import { siteData, type SiteData } from "./state/siteData";
import { ReliefState } from "./ui/reliefState";
import { watchScrollEnd, type ScrollEndWatcher } from "./utils/scrollFade";
import {
  loadedExtras,
  loadExtras,
  loadFeatures,
  loadLocal,
  loadPhone,
  loadSearch,
  loadWrapped,
} from "./services/featureLoader";
import type { DataLoaderOptions } from "./services/dataLoader";
import type { LocalInfo } from "./services/localStore";
import { LOCAL_FLIGHTS_KEY, wantsReopen } from "./state/localFlags";
import { storedFlag } from "./utils/storedFlag";
import { watchFileDrops } from "./ui/fileDropWatch";
import { cartoTransformRequest, FALLBACK_STYLE } from "./baseStyle";
import { followBaseStyle } from "./baseStyleLoader";
import {
  CROSS_SECTION_UNAVAILABLE_MESSAGE,
  followSearchKey,
  loadLazyBundle,
  LOCAL_UNAVAILABLE_MESSAGE,
  MOBILE_BAR_UNAVAILABLE_MESSAGE,
  prepareOnIntent,
  REPLAY_UNAVAILABLE_MESSAGE,
  SEARCH_UNAVAILABLE_MESSAGE,
  STATS_UNAVAILABLE_MESSAGE,
  TOUR_UNAVAILABLE_MESSAGE,
  WRAPPED_BUNDLE_MESSAGES,
  WRAPPED_UNAVAILABLE_MESSAGE,
  type FeatureToggle,
} from "./ui/lazyBundles";
import { applyPendingFilterChanges, restoreState } from "./ui/stateRestore";
import { setLocalStateMode } from "./ui/stateManager";
import {
  followAttributionHeight,
  followKeyboard,
  followPageZoom,
  followReplayAvailability,
  holdPageScale,
  setupButtonSync,
  setupStatsRail,
} from "./ui/appChrome";
import { followLinkedFlights } from "./ui/linkedFlights";
import { canReplay, replayHint } from "./ui/replayButton";
import { StartView, startViewPadding, windowSize } from "./ui/startView";
import {
  datasetIndex,
  shownSelection,
  type PathIdsByAirport,
} from "./calculations/datasetIndex";
import type { StoreAccessors } from "./state/store";
import { TOGGLE_KEYS } from "./state/toggles";
import {
  followedUnreadLink,
  resolveShareToken,
  UNREAD_LINK_MESSAGE,
} from "./state/shareToken";
import {
  SHARE_INTRO_PARAM,
  SHARE_TOKEN_PARAM,
  takeShareIntro,
} from "./state/urlState";
import type { ReplayManager } from "./ui/replayManager";
import type { StatsManager } from "./ui/statsManager";
import type { WrappedManager } from "./ui/wrappedManager";
import type {
  AircraftModels,
  AirportMarker,
  LayerHandle,
  PathInfo,
  PathSegment,
  AppState,
  CameraView,
} from "./types";
import { trustedHtml } from "./utils/trustedHtml";

/**
 * Map configuration passed to constructor
 */
export interface MapConfig {
  bounds: [[number, number], [number, number]];
  cartoApiKey?: string | undefined;
  dataDir: string;
  /** The years with flights, ascending (see yearPreload.ts) */
  years?: number[] | undefined;
  /** The day the site was built, "YYYY-MM-DD" in UTC */
  builtOn?: string | undefined;
  /** Short hash of the commit the site was built from, "" when unknown */
  commit?: string | undefined;
  /** The commit's page, "" when the repository it is in is unknown */
  commitUrl?: string | undefined;
  /**
   * Hash of the generator the site was built with, its Python among it
   * (site_assets.generator_hash): what a dataset of Your flights is of
   */
  generator?: string | undefined;
  /**
   * Where the data files come from when not from the site: the flights a
   * visitor dropped, kept in the browser (ui/localStart.ts)
   */
  dataSource?: Pick<DataLoaderOptions, "fetchJson" | "fetchBytes"> | undefined;
  /** What is known about those flights while the page shows them */
  localFlights?: LocalInfo | undefined;
}

/** Delay before a Wrapped panel restored from state opens again */
const WRAPPED_RESTORE_DELAY_MS = 500;

/**
 * The touches the touch clock is told of: the start, and the end, from
 * which a tap's click is measured (see TouchClock.note)
 */
const TOUCH_CLOCK_EVENTS = ["touchstart", "touchend", "touchcancel"] as const;

/**
 * How long the map may take to draw once the data is in. The map draws
 * through its worker; a worker that failed to start only says so in the
 * console, and the page would otherwise show an empty map and nothing else.
 */
export const MAP_STALL_MS = 20_000;

/** Said when the map has not finished drawing after MAP_STALL_MS */
export const MAP_STALL_MESSAGE =
  "The map is taking long to draw. If it stays empty, reload the page.";

/**
 * The controls whose press may wait for a lazy bundle (toggleLazily, and the
 * showWrapped of ui/actions.ts)
 */
type LazyToggle =
  | FeatureToggle
  | "toggleReplay"
  | "toggleSearch"
  | "toggleLocalFlights"
  | "showWrapped";

/** A failure whose message is for the user, shown in place of the map */
export class UnsupportedBrowserError extends Error {}

// The store-backed properties of STORE_ACCESSOR_KEYS. The accessors are
// defined once on the prototype by `defineStoreAccessors` below; this only
// gives them their types.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MapApp extends StoreAccessors {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MapApp {
  // Observable state store
  readonly store: AppStore;

  // Plain values nothing has to follow: they are read where they are used,
  // so the store would only announce changes nobody listens to
  /** Model names from metadata.json; empty until it has loaded */
  aircraftModels: AircraftModels = {};
  /** Colour range of the altitude layer, replaced by every layer build */
  altitudeRange: Range = { ...DEFAULT_ALTITUDE_RANGE };
  /** Colour range of the speed layer, stretched over the dataset's speeds */
  airspeedRange: Range = { ...DEFAULT_AIRSPEED_RANGE };
  /** The speeds of every flight, from metadata.json: the range to fall back to */
  metadataAirspeedRange: Range = { ...DEFAULT_AIRSPEED_RANGE };

  // Every manager is handed the whole app, so whatever stays writable below
  // is writable from all of them. The fields that nothing reassigns after
  // the constructor say so, which leaves the compiler enforcing a mutable
  // surface of the map, the two fields the managers do write, and the
  // managers themselves.

  // Configuration
  readonly config: MapConfig;

  // Non-store state
  isInitializing: boolean;
  /** Set by destroy(), so work that was already in flight can stand down */
  private destroyed = false;
  /**
   * Aborted by destroy(). DOM listeners the app and its managers add for
   * as long as the app lives pass its signal, so one call removes them all.
   */
  private readonly lifetime = new AbortController();
  /**
   * The controls of a lazy bundle a click waits for the bundle for, which
   * tell the later of two presses (latestPress in ui/actions.ts)
   */
  readonly pendingToggles = new Set<LazyToggle>();
  /** Files dropped on the page before the bundle of Your flights arrived */
  private readonly pendingDrops: (File | FileSystemEntry)[] = [];
  /** The view a first visit opens on, which Reset view goes back to */
  private readonly startView = new StartView(this);
  /** The map events setupEventHandlers() listens to, kept to remove them */
  private mapHandlers: {
    moveend?: (e: object) => void;
    zoomend?: (e: object) => void;
    click?: (e: MapMouseEvent) => void;
    touch?: (e: MapTouchEvent) => void;
  } = {};
  /** Tells the map's taps from its clicks (see handleMapClick) */
  readonly touchClock = new TouchClock();

  // Map and layers
  map: MapLibreMap | null;
  /**
   * Resolves with the map once its style has loaded and every source and
   * layer of MAP_SOURCES and MAP_LAYERS exists, empty. That style is
   * FALLBACK_STYLE, which needs no network, so the base style of CARTO
   * neither delays it nor can fail it. It rejects when the layers
   * themselves cannot be added, which fails `initialize()` and is reported
   * like any other failure of the start-up, and when the app is destroyed
   * first, so nothing waits on it for good.
   * `initialize()` waits for it before the first data is loaded, so code
   * that runs from there on may use the sources directly; anything that can
   * run earlier (a constructor, a click during the load) goes through this.
   */
  readonly mapReady: Promise<MapLibreMap>;
  /** What `destroy()` rejects `mapReady` with, to be told from a failure */
  private readonly destroyedReason = new Error(
    "the app was destroyed before the map was ready",
  );
  private resolveMapReady!: (map: MapLibreMap) => void;
  private rejectMapReady!: (reason: unknown) => void;
  /** Takes back `keepMarkerTapsFromZoom`, set with the map */
  private releaseMarkerTaps: (() => void) | null = null;
  /**
   * When an airport's marker or its code was last clicked. The popup the click
   * opens pans the map until it shows in full, which can carry the airport
   * out from under the second tap of a double tap, and the map gets that
   * one: it must not close the popup. By the time of the event, as in
   * createActivationFilter, since a busy page hands the second tap over late.
   */
  private airportClickAt = -Infinity;

  // Handles of the layers the map is created with. The layers are never
  // added or removed; the handles switch their visibility.
  readonly heatmapLayer: LayerHandle;
  readonly aviationLayer: LayerHandle;
  readonly altitudeLayer: LayerHandle;
  readonly airspeedLayer: LayerHandle;
  readonly airportLayer: LayerHandle;
  readonly selectionHighlightLayer: LayerHandle;
  /** The same six, for attaching them to the map in one go */
  private readonly layerHandles: MapLayerHandle[];

  // Airport markers (non-store)
  readonly airportMarkers: Record<string, AirportMarker>;

  /**
   * Replay state. It lives here rather than in the replay manager because
   * the app reads it on every map click and layer redraw, which must not
   * depend on whether the feature bundle has been fetched.
   */
  readonly replayState: ReplayState;

  /** What the layer manager and the relief's code share (ui/reliefState.ts) */
  readonly relief: ReliefState;

  // Saved state
  savedState: AppState | null;
  restoredYearFromState: boolean;
  /**
   * The year a first visit opens on: the newest one, see resolveYearSelection.
   * Empty until the list of years has come, or failed to: the one the page
   * ships with then.
   */
  defaultYear = "";
  /**
   * Whether the page shows all years for want of any year to name, which is
   * no choice of the visitor's (see applyMetadata); a year picked since is
   */
  yearStandsIn = false;

  // Managers, created by initialize() and there from then on
  stateManager!: StateManager;
  dataManager!: DataManager;
  layerManager!: LayerManager;
  filterManager!: FilterManager;
  pathSelection!: PathSelection;
  airportManager!: AirportManager;
  mapOrientation!: MapOrientation;
  /**
   * Replay, Wrapped and the statistics panel live in lazily loaded
   * bundles, so these are undefined until the user first opens one. Reach
   * them through `loadReplay()` / `loadWrapped()` / `loadStats()`; read
   * them directly only where the feature must already be open for the code
   * to run at all.
   */
  statsManager?: StatsManager | undefined;
  replayManager?: ReplayManager | undefined;
  wrappedManager?: WrappedManager | undefined;
  uiToggles!: UIToggles;
  mobileBar!: MobileBar | null;

  /** Pending reopening of a Wrapped panel that was open when state was saved */
  private wrappedRestoreTimer: ReturnType<typeof setTimeout> | null = null;

  /** Scroll-end watchers of the two control columns */
  private columnScrollWatchers: ScrollEndWatcher[] = [];

  /** Aborts once the app is destroyed; for listeners that live as long */
  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  /**
   * airports.json and metadata.json, once loaded (state/siteData.ts). The
   * app reads them there; this is for the e2e tests, off window.mapApp.
   */
  get siteData(): Readonly<SiteData> {
    return siteData;
  }

  /**
   * Whether a replay (of one flight or of all), the hotspot tour or Wrapped
   * holds the map: the search and the cross-section do not open then, as
   * they would move the map or draw on it under them
   */
  get mapHeld(): boolean {
    return isMapHeld(this.store);
  }

  /** Path info of the loaded dataset (single source of truth: currentData) */
  get fullPathInfo(): PathInfo[] | null {
    return this.currentData?.path_info ?? null;
  }

  /** Segments of the loaded dataset (single source of truth: currentData) */
  get fullPathSegments(): PathSegment[] | null {
    return this.currentData?.path_segments ?? null;
  }

  /**
   * Paths per airport among the flights the year/aircraft filter keeps. A
   * click on an airport selects these, so it never picks a flight the map
   * does not show.
   */
  get airportToPaths(): PathIdsByAirport {
    const data = this.currentData;
    // No prototype, like the index's own: an airport name is data
    if (!data) return Object.create(null) as PathIdsByAirport;
    return datasetIndex(data)
      .filter(this.selectedYear, this.selectedAircraft)
      .pathIdsByAirport();
  }

  constructor(config: MapConfig) {
    this.store = new AppStore();
    this.config = config;
    // A probe a torn-down app left measures again for this one
    resetSafeArea();

    // Non-store state
    this.isInitializing = true;

    // Map and layers
    this.map = null;
    this.mapReady = new Promise((resolve, reject) => {
      this.resolveMapReady = resolve;
      this.rejectMapReady = reject;
    });
    // Whoever waits for the map handles its failure. Destroyed before anyone
    // does, the rejection would otherwise count as unhandled.
    this.mapReady.catch(() => {});
    const heatmap = new MapLayerHandle(HEATMAP_LAYER_IDS);
    const aviation = new MapLayerHandle([MAP_LAYERS.aviation]);
    // The lines first: the e2e driver reads a mode's layer off the front
    const altitude = new MapLayerHandle([
      MAP_LAYERS.pathsAltitude,
      MAP_LAYERS.pathsAltitudeSelected,
      MAP_LAYERS.pathsAltitudeRibbons,
      MAP_LAYERS.pathsAltitudeSelectedRibbons,
    ]);
    const airspeed = new MapLayerHandle([
      MAP_LAYERS.pathsAirspeed,
      MAP_LAYERS.pathsAirspeedSelected,
      MAP_LAYERS.pathsAirspeedRibbons,
      MAP_LAYERS.pathsAirspeedSelectedRibbons,
    ]);
    const airports = new AirportLayerHandle();
    const highlight = new MapLayerHandle([
      MAP_LAYERS.selectionHighlight,
      MAP_LAYERS.selectionHighlightRibbons,
    ]);
    this.heatmapLayer = heatmap;
    this.aviationLayer = aviation;
    this.altitudeLayer = altitude;
    this.airspeedLayer = airspeed;
    this.airportLayer = airports;
    this.selectionHighlightLayer = highlight;
    this.layerHandles = [
      heatmap,
      aviation,
      altitude,
      airspeed,
      airports,
      highlight,
    ];

    // Airport markers (non-store)
    this.airportMarkers = {};

    this.replayState = new ReplayState();
    this.relief = new ReliefState(this.store);

    // Saved state
    this.savedState = null;
    this.restoredYearFromState = false;
  }

  async initialize(): Promise<void> {
    // A shared link's token is the ordinary link by now (startApp). Before
    // the first save of the state writes the link anew without the intro:
    const intro = takeShareIntro();
    // Input from the page open on, while the data and the feature bundle
    // are on their way, makes the view the visitor's, and the intro does
    // not play over it. The first input ends the listening, as do the
    // intro starting, it being decided against and the app going
    const input = new AbortController();
    if (intro) {
      for (const type of INPUT_EVENTS) {
        window.addEventListener(
          type,
          (event) =>
            KEYS_NOT_INPUT.has((event as KeyboardEvent).key) || input.abort(),
          { capture: true, passive: true, signal: input.signal },
        );
      }
      this.signal.addEventListener("abort", () => input.abort(), {
        signal: input.signal,
      });
    }
    // The year the page ships with (see the preload below), before a year
    // of the link or the last visit takes the dropdown over
    const yearSelect = domCache.get("year-select", HTMLSelectElement);
    const shipped = yearSelect?.value;
    restoreState(this);
    const { unread } = this.stateManager;
    if (intro) {
      // The sender's flights, not the visitor's: their next visit without a
      // link opens on their own (StateManager.visiting, which a reload has
      // from the history's entry instead). Nor does the link
      // open the statistics the sender had open, which on a phone are a
      // sheet over the map the intro plays on.
      this.stateManager.visiting = true;
      delete this.savedState?.statsPanelVisible;
    }
    this.setupMap();
    const frameLinked = followLinkedFlights(this);
    this.initializeManagers();
    setupButtonSync(this);
    setupStatsRail(this);

    // The data goes into sources that only exist once the style has loaded.
    // The page asks for the files early (the year's in yearPreload.ts), so
    // waiting here does not hold their download back, and the year the page
    // ships with is decoded meanwhile if it is still the one to show: it
    // waited for the style and the metadata, while its file had long
    // arrived. Not another year, which the metadata may not have, nor over
    // the flights a visitor dropped (dataSource), which have years of their
    // own.
    if (shipped && yearSelect.value === shipped && !this.config.dataSource) {
      this.dataManager.preloadYear(shipped);
    }
    try {
      await this.mapReady;
    } catch (error) {
      // Destroyed while waiting: `destroy()` settled the wait, and nothing
      // failed. Asked of the state, so a layer failure that races a destroy
      // does not tear down a second time; but such a failure is one all
      // the same, and with nobody left to show it to it is at least logged.
      if (this.destroyed) {
        if (error !== this.destroyedReason) logError(error);
        return;
      }
      // The controls are bound by now and the managers listen to the store.
      // None of them may go on acting on a map that has no layers, and the
      // failure notice takes the map's place, so the map goes as well.
      this.destroy();
      this.map?.remove();
      this.map = null;
      throw error;
    }
    if (this.destroyed) return;

    // Load airports and metadata
    await loadInitialData(this);
    // Destroyed while the data came: what follows would put the map's
    // handlers back, start the timers and save a view nobody shows
    if (this.destroyed) return;
    if (this.map) this.watchMapStall(this.map);

    // Setup map event handlers
    this.setupEventHandlers();

    // The line of a cross-section the link or the last visit had, which
    // the tool opens on (ui/crossSection.ts). Neither it nor Wrapped opens
    // over a load that failed, where they would show nothing but zeros, and
    // the line goes with it as Wrapped's flag does below: the saves and
    // Copy link would hand on a cross-section nobody sees. Dropped before
    // the first load is over: a change after it is the visitor's, and would
    // save the view of a copied link as theirs (StateManager.unread).
    const loaded = this.currentData !== null;
    if (!loaded) this.crossSectionLine = "";

    // Mark initialization as complete. Reset view waited for it.
    this.isInitializing = false;
    this.syncResetButton();
    // Where the visitor moved the map of a copied link meanwhile, which
    // nothing saved
    if (unread && !this.stateManager.unread) this.stateManager.scheduleSave();

    // Opened only if the line is still wanted once the bundle has come: a
    // Reset view meanwhile let go of it.
    if (this.crossSectionLine) {
      this.toggleCrossSection(() => !!this.crossSectionLine);
    }

    // A link to shared flights draws them in (ui/shareIntro.ts), with the
    // feature bundle their profile fetches as well; not over a load that
    // failed, which has no flights to draw, and the bundle is not fetched,
    // nor once the visitor has moved the view (see above). Where it does not
    // play, for want of its code as well, the flights are framed as those of
    // any link: the map stayed on the start view, where they are a speck.
    if (intro && loaded) {
      frameLinked(
        loadFeatures().then((f) => {
          const played = !input.signal.aborted && f?.playShareIntro(this);
          input.abort();
          return played;
        }),
      );
    } else {
      input.abort();
      frameLinked();
    }

    // Restore wrapped panel state if it was open
    const state = this.savedState;
    if (state?.wrappedVisible && !loaded) delete state.wrappedVisible;
    if (state?.wrappedVisible) {
      this.wrappedRestoreTimer = setTimeout(() => {
        this.wrappedRestoreTimer = null;
        void this.loadWrapped()
          .then((manager) => {
            // The bundle may arrive after the app was torn down
            if (!this.destroyed) manager?.showWrapped();
          })
          .catch(logError)
          // Opened or not, even failed, the restore is done: saves stop
          // writing the flag it had (see StateManager.panelVisible)
          .finally(() => delete state.wrappedVisible);
      }, WRAPPED_RESTORE_DELAY_MS);
    }

    // Apply filter changes made through the selects while loading
    await applyPendingFilterChanges(this);
  }

  /** Say so when the map has not drawn MAP_STALL_MS after the data came */
  private watchMapStall(map: MapLibreMap): void {
    const timer = setTimeout(() => {
      // A hidden tab draws nothing, and is no sign of a failure. Nor is a
      // map that has all it needs without having drawn since: no data came
      if (!this.destroyed && !document.hidden && !map.loaded()) {
        showToast(MAP_STALL_MESSAGE, "error", RELOAD_ACTION);
      }
    }, MAP_STALL_MS);
    map.once("idle", () => {
      clearTimeout(timer);
      // An error stays until dismissed; this one is over once the map drew
      dismissToast(MAP_STALL_MESSAGE);
    });
  }

  /**
   * Cancel pending work and take down everything the app set up: the DOM
   * listeners (through the lifetime signal), the map events, every store
   * subscription and the chrome built at runtime. The map itself and the
   * layers on it stay as they are.
   */
  destroy(): void {
    this.destroyed = true;
    // `initialize()` may still be waiting for it. Nothing happens when the
    // map was ready already.
    this.rejectMapReady(this.destroyedReason);
    if (this.wrappedRestoreTimer !== null) {
      clearTimeout(this.wrappedRestoreTimer);
      this.wrappedRestoreTimer = null;
    }
    this.lifetime.abort();
    resetSafeArea(true);
    if (this.map) {
      const { moveend, zoomend, click, touch } = this.mapHandlers;
      if (moveend) this.map.off("moveend", moveend);
      if (zoomend) this.map.off("zoomend", zoomend);
      if (click) this.map.off("click", click);
      if (touch) {
        for (const type of TOUCH_CLOCK_EVENTS) this.map.off(type, touch);
      }
      this.map.off("moveend", this.syncResetButton);
      this.map.off("error", this.handleMapError);
    }
    this.releaseMarkerTaps?.();
    this.releaseMarkerTaps = null;
    this.mapHandlers = {};
    this.layerManager?.destroy();
    this.airportManager?.destroy();
    this.mapOrientation?.destroy();
    this.dataManager?.destroy();
    this.stateManager?.cancelSave();
    this.replayManager?.destroy();
    this.wrappedManager?.destroy();
    this.statsManager?.destroy();
    this.mobileBar?.destroy();
    for (const watcher of this.columnScrollWatchers) watcher.stop();
    this.columnScrollWatchers = [];
    this.store.unsubscribeAll();
  }

  private setupMap(): void {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) {
      throw new UnsupportedBrowserError(
        "WebGL 2 is not available. " +
          (isAppleTouch()
            ? "If Lockdown Mode is on, turn it off for this website in Safari's page menu, or update your device."
            : "Turn on hardware acceleration or try another browser."),
      );
    }
    // Free the test context immediately
    gl.getExtension("WEBGL_lose_context")?.loseContext();

    // MapLibre runs every camera move through easeTo or flyTo and shortens
    // those to nothing under reduced motion, the app's own included; the
    // glide after a drag goes with them. It asks the media query itself on
    // every move as long as it is not given `reduceMotion`, so a change of
    // the setting takes effect without a reload. The tile and label fades
    // are the one animation it would still run, and are set here once.
    const animate = !prefersReducedMotion();

    // A saved zoom of 0 is a view like any other, not a missing one. A
    // link may carry a centre alone (written by hand, or cut short); it is
    // still where the reader was sent, so it gets the default zoom.
    const center = this.savedState?.center;
    const bearing = this.savedState?.bearing ?? 0;
    const savedZoom = this.savedState?.zoom;
    const view = center
      ? {
          center: toLngLat([center.lat, center.lng]),
          // Saved state counts zoom the way Leaflet did, one level above
          // the map's. A level below the map's range is a view from before
          // the switch that the map can no longer show.
          zoom:
            savedZoom === undefined
              ? DEFAULT_ZOOM
              : Math.max(MAP_MIN_ZOOM, stateZoomToMap(savedZoom)),
        }
      : {
          bounds: toBounds(this.config.bounds),
          // A fit turns the map north up unless it is told the bearing
          fitBoundsOptions: {
            padding: startViewPadding(domCache.get("map")!),
            bearing,
          },
        };

    // A style given as an object is taken in on the next animation frame,
    // so a tab opened in the background starts up once it is first shown
    const map = new MapLibreMap({
      container: "map",
      style: FALLBACK_STYLE,
      transformRequest: cartoTransformRequest(this.config.cartoApiKey),
      ...view,
      minZoom: MAP_MIN_ZOOM,
      maxZoom: MAP_MAX_ZOOM,
      // Pinch, scroll and double tap already zoom; a navigation control
      // only costs a corner of the map. The attribution is added below,
      // expanded: the default one collapses on a narrow map.
      attributionControl: false,
      // The map turns and tilts by MapLibre's own gestures (right or ctrl
      // drag, two fingers, shift with the arrow keys); the compass of
      // MapOrientation brings it back. A view opens north up and flat
      // unless the link or the saved state says otherwise.
      bearing,
      pitch: this.savedState?.pitch ?? 0,
      maxPitch: MAP_MAX_PITCH,
      fadeDuration: animate ? 300 : 0,
    });
    map.addControl(new AttributionControl({ compact: false }), "bottom-right");
    followAttributionHeight(map, this.signal);
    followPageZoom(map, this.signal);
    this.map = map;
    // A first visit has just been fitted to it, and a saved view or a link
    // may show the very same (see isStartView)
    this.startView.measure(map);
    this.releaseMarkerTaps = keepMarkerTapsFromZoom(map);

    // Registered before anything can fail. Without a listener MapLibre
    // writes every error to the console itself.
    map.on("error", this.handleMapError);
    followTileFailures(this, map);
    // Before any other listener of the map, which may ask whether it has
    // its WebGL context (hasLostContext)
    followContextLoss(map);

    // For as long as the app lives, like its other DOM listeners
    const mapCanvas = map.getCanvas();
    const lifetime = { signal: this.signal };
    const interrupted = "Map rendering interrupted, restoring…";
    mapCanvas.addEventListener(
      "webglcontextlost",
      (e) => {
        e.preventDefault();
        logError("WebGL context lost");
        showToast(interrupted, "error");
      },
      lifetime,
    );
    mapCanvas.addEventListener(
      "webglcontextrestored",
      () => {
        // An error stays until dismissed, and this one has put itself right
        dismissToast(interrupted);
        showToast("Map rendering restored", "info");
      },
      lifetime,
    );
    // The skip link's own jump landed on the map's container, where the
    // arrow keys and + do nothing, and put #map into the history, where
    // Back then stopped without changing anything. It hands the focus to
    // the canvas, which takes them.
    document.querySelector(".skip-nav")?.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        mapCanvas.focus();
      },
      lifetime,
    );

    whenStyleReady(map)
      .then(() => {
        // Destroyed within the frame the style takes: `mapReady` is settled
        // and there is nobody to add the layers for
        if (this.destroyed) return;
        addDataLayers(map);
        for (const handle of this.layerHandles) handle.attach(map);
        this.resolveMapReady(map);
        // Only now: the swap carries over the layers that were just added
        followBaseStyle(map, this.config.cartoApiKey, this.signal);
      })
      // A layer the style refuses throws in here. `initialize` waits for
      // `mapReady`, so without this it would wait forever and the page would
      // show an empty map with no word of why.
      .catch((error: unknown) => this.rejectMapReady(error));
  }

  /**
   * Report what the map could not load. A tile or a glyph that fails leaves
   * a hole and nothing more, but for the layers followTileFailures speaks
   * for, and the base style is not the map's to load.
   */
  private readonly handleMapError = (e: { error?: unknown }): void => {
    const error = e.error;
    const message = error instanceof Error ? error.message : String(error);
    logError(`Map error: ${message}`);
  };

  private initializeManagers(): void {
    this.dataManager = new DataManager(this);
    this.layerManager = new LayerManager(this);
    this.filterManager = new FilterManager(this);
    this.pathSelection = new PathSelection(this);
    this.airportManager = new AirportManager(this);
    this.mapOrientation = new MapOrientation(this);
    this.uiToggles = new UIToggles(this);
    this.mobileBar = null;
    this.followMobileBar();
    followLayerVisibility(this);
    followHeatLegend(this);
    followSatelliteSwitch(this);
    followSelectionHighlight(this);
    followStatsPanel(this);
    prepareOnIntent(this);
    followSearchKey(this);
    holdPageScale();
    followKeyboard(this.signal);
    followReplayAvailability(this);
    this.followFlightProfile();
    this.store.subscribeKeys(
      [
        ...TOGGLE_KEYS,
        "selectedYear",
        "selectedAircraft",
        "selectedPathIds",
        "currentData",
        "replayActive",
        "crossSectionLine",
      ],
      this.syncResetButton,
    );
    this.map?.on("moveend", this.syncResetButton);
    this.syncResetButton();
    if (this.map) {
      this.followWindowSize(this.map);
      // From now on, as the map moves while the flights load. Not a move of
      // the overview in Wrapped, which nothing saves.
      const unfollow = onHandMove(this.map, () => {
        if (!this.wrappedVisible) this.stateManager.unread = false;
      });
      this.signal.addEventListener("abort", unfollow);
    }
    this.followColumnScrollEnd();
  }

  /**
   * Fit the start view to the window again as its size changes, a phone
   * turned above all, and bring an open airport popup back into view. A frame
   * after the map has taken on the size: the bar, and the greatest height of
   * the popup, have settled by then. The map also resizes in a window that
   * stays as it is: for the statistics, which have a pan of their own and
   * put the fit off until they close, and for an export. A mode that holds
   * the map keeps its camera and gives back the view of before, fitted to
   * the window of before: so the start view is fitted at the end of a move as
   * well, which makes up for a turn meanwhile. A popup the user had moved the
   * map away from stays off the map.
   */
  private followWindowSize(map: MapLibreMap): void {
    const container = map.getContainer();
    let { clientWidth: width, clientHeight: height } = container;
    // As of the last resize: the map may not have the window's own size yet
    let size = windowSize();
    let panned = size;
    const fit = (then?: () => void): void => {
      requestAnimationFrame(() => {
        if (this.destroyed || this.mapHeld) return;
        this.startView.refit(map, size);
        then?.();
      });
    };
    const arrived = (): void => fit();
    map.on("moveend", arrived);
    this.signal.addEventListener("abort", () => map.off("moveend", arrived));
    map.on("resize", () => {
      size = windowSize();
      // On its way, the popup is asked for once the map is at rest
      const shown =
        map.isMoving() || this.airportManager.popupWasWithin(width, height);
      ({ clientWidth: width, clientHeight: height } = container);
      fit(() => {
        if (panned === (panned = size)) return;
        if (shown) this.airportManager.panPopupAtRest();
      });
    });
  }

  /**
   * Mount the phone's bar (ui/mobileBar.ts) once the phone layout applies,
   * at the start or on a turn or a resize later: it comes with the phone
   * bundle, which a desktop never fetches. A phone has asked for the
   * bundle as the page started (startApp), so the bar stands in for the
   * control columns as soon as the managers are there; the columns do not
   * show in the phone layout meanwhile (styles.css). From then on the bar
   * follows the layout itself. Without its code the columns show after
   * all, and the next turn into the phone layout asks again, as does the
   * page coming back online.
   */
  private followMobileBar(): void {
    let loading = false;
    const mount = (phone: boolean): void => {
      if (!phone || loading || this.mobileBar) return;
      loading = true;
      void loadLazyBundle(loadPhone, MOBILE_BAR_UNAVAILABLE_MESSAGE).then(
        (phone) => {
          loading = false;
          // The columns stand in for the bar meanwhile (styles.css)
          document.body.classList.toggle("mobile-bar-unavailable", !phone);
          if (!phone || this.destroyed || this.mobileBar) return;
          stop();
          this.mobileBar = phone.MobileBar.mountFor(this);
        },
      );
    };
    const following = new AbortController();
    const unfollow = followPhoneLayout(mount);
    const stop = (): void => {
      unfollow();
      following.abort();
    };
    window.addEventListener("online", () => mount(isPhoneLayout()), {
      signal: following.signal,
    });
    this.signal.addEventListener("abort", stop, { once: true });
    mount(isPhoneLayout());
  }

  // Reset view (ui/startView.ts)

  /** Go back to what a first visit shows; says why where it cannot */
  resetView(): Promise<void> {
    return this.startView.resetView();
  }

  /** Whether Reset view can be pressed */
  canResetView(): boolean {
    return this.startView.canResetView();
  }

  /** Why Reset view cannot be pressed now; null when it can */
  resetViewReason(): string | null {
    return this.startView.resetViewReason();
  }

  /** Whether `view` is the one the start view was fitted to */
  isStartView(view: CameraView): boolean {
    return this.startView.isStartView(view);
  }

  /** Whether Reset view would change nothing */
  isReset(): boolean {
    return this.startView.isReset();
  }

  /** Bring the control of Reset view, and the phone's row, into step */
  readonly syncResetButton = (): void => this.startView.syncResetButton();

  /** Whether the current selection can be replayed (ui/replayButton.ts) */
  canReplay(): boolean {
    return canReplay(this);
  }

  /** Why the selection cannot be replayed, null if it can */
  replayHint(): string | null {
    return replayHint(this);
  }

  /**
   * Open or close replay, fetching the feature bundle on first use. Clicks
   * that land while the bundle is still on its way are dropped: each one
   * queued a toggle of its own, and two quick ones opened replay and closed
   * it again the moment the bundle arrived. What opened meanwhile is not
   * closed by the late click, nor covered by a replay (toggleMode). One
   * flight or several, the replay manager plays them; the replay of every
   * flight holds the control.
   */
  toggleReplay(): void {
    if (this.replayActive && this.replayState.all) return;
    if (this.replayManager) {
      this.replayManager.toggleReplay();
      // Asked for by name, it plays: a second press of Play said nothing
      // new. Not where the system asks for less motion, nor from the
      // flight profile, which opens it at a moment (ui/flightProfile.ts)
      if (this.replayActive && !prefersReducedMotion()) {
        this.replayManager.playReplay();
      }
      return;
    }
    this.toggleMode(
      "toggleReplay",
      () => this.loadReplay(),
      // Decided again: the selection may have changed meanwhile
      () => !this.replayActive && !this.wrappedVisible && this.toggleReplay(),
    );
  }

  /**
   * As toggleLazily, for a mode that takes the map: a year picked while its
   * code came is loaded first, and it does not start over what was opened
   * since the press, such as a search being typed in. The statistics are no
   * such thing: they stand beside a mode, and stay open under it on a phone.
   * Nor is the phone's Filter sheet once a filter was picked in it, the
   * only place to pick one there: the mode plays what was picked, and
   * closes the sheet as it starts (MobileBar.followEdge). One without a
   * pick yet would close under the finger.
   */
  private toggleMode<T>(
    name: LazyToggle,
    load: () => Promise<T | null | undefined>,
    toggle: (module: T) => void,
  ): void {
    const later = this.filterManager.laterSwitch();
    const latest = latestPress(this);
    let beside = '[data-action="toggleStats"]';
    this.toggleLazily(
      name,
      async () => {
        const module = await load();
        // Every sheet of the bar is this one element
        if ((await later()) && this.mobileBar?.currentTab() === "filter") {
          beside += ",#mobile-sheet";
        }
        return module;
      },
      (module) => latest(beside) && toggle(module),
    );
  }

  /**
   * Open or close the replay of all flights (ui/replayAll.ts), which comes
   * with the feature bundle. As for Replay, a click while the bundle is on
   * its way is dropped, and one that loads nothing says so.
   */
  toggleReplayAll(): void {
    this.toggleMode(
      "toggleReplayAll",
      () => loadLazyBundle(loadFeatures, REPLAY_UNAVAILABLE_MESSAGE),
      (features) => features.toggleReplayAll(this),
    );
  }

  /** Start or stop the hotspot tour (ui/hotspotTour.ts), as Replay all */
  toggleHotspotTour(): void {
    this.toggleMode(
      "toggleHotspotTour",
      () => loadLazyBundle(loadFeatures, TOUR_UNAVAILABLE_MESSAGE),
      (features) => features.toggleHotspotTour(this),
    );
  }

  /**
   * Fetch a lazy bundle for the control `name` and run `toggle` with it,
   * dropping a click on the same control while the bundle is on its way,
   * which the control shows if it was `pressed`
   */
  private toggleLazily<T>(
    name: LazyToggle,
    load: () => Promise<T | null | undefined>,
    toggle: (module: T) => void,
    pressed = true,
  ): void {
    const pending = this.pendingToggles;
    if (pending.has(name)) return;
    pending.add(name);
    (pressed ? showLoading(name, load()) : load())
      .then((module) => {
        pending.delete(name);
        if (module && !this.destroyed) toggle(module);
      })
      .catch((error: unknown) => {
        pending.delete(name);
        logError(error);
      });
  }

  /**
   * Open or close the cross-section (ui/crossSection.ts), which comes with
   * the feature bundle, dropping clicks while it is on its way as above.
   * With `still` it is not a press but a restored state, and opens only if
   * that says so then.
   */
  toggleCrossSection(still?: () => boolean): void {
    this.toggleLazily(
      "toggleCrossSection",
      () => loadLazyBundle(loadFeatures, CROSS_SECTION_UNAVAILABLE_MESSAGE),
      (features) => (still?.() ?? true) && features.toggleCrossSection(this),
      !still,
    );
  }

  /**
   * Open or close the search of airports and places (ui/locationSearch.ts),
   * which comes with a bundle of its own. As for Replay all, a press while
   * the bundle is on its way is dropped, and one that loads nothing says
   * so. Not while a replay, the hotspot tour or Wrapped holds the map, which
   * a search would move under them: their holds say so on the button, and
   * `/` does nothing meanwhile. With `open`, as for `/`, a search that is
   * open already takes the focus back to its field rather than closing.
   * What is typed while the bundle comes goes into its field: the first
   * keys after `/` were lost.
   */
  toggleSearch(open = false): void {
    if (this.mapHeld) return;
    let typed = "";
    const keep = (event: KeyboardEvent): void => {
      if (
        // Not a second "/", the shortcut that opens the search
        event.key.length < 2 &&
        event.key !== "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        // Not the keys of a field gone to meanwhile (the flight list's
        // search, a select), which are typed there. An element, or the
        // document, which has no matches.
        !(event.target as Element).matches?.(KEYED_FIELDS)
      ) {
        // Nor the map's: "+" and "-" would zoom it as well
        event.preventDefault();
        event.stopPropagation();
        typed += event.key;
      }
    };
    this.toggleLazily(
      "toggleSearch",
      // Only by the press that fetches it: one dropped meanwhile would
      // leave its listener behind
      () => {
        document.addEventListener("keydown", keep, true);
        return loadLazyBundle(loadSearch, SEARCH_UNAVAILABLE_MESSAGE).finally(
          () => document.removeEventListener("keydown", keep, true),
        );
      },
      (search) => search.toggleSearch(this, open, typed),
    );
  }

  /**
   * Open or close Your flights, the panel that takes the KML files a
   * visitor drops on the page and shows them in place of the site's, from
   * its own bundle (ui/localFlights.ts). With `dropped`, the files dragged
   * onto the page, the panel opens and takes them.
   */
  toggleLocalFlights(dropped?: FileList | (File | FileSystemEntry)[]): void {
    if (this.mapHeld && !dropped) return;
    // Files dropped while the bundle is on its way wait for it: a second
    // call while the first is pending is not made again (toggleLazily)
    if (dropped) this.pendingDrops.push(...Array.from(dropped));
    this.toggleLazily(
      "toggleLocalFlights",
      async () => {
        const local = await loadLazyBundle(
          loadLocal,
          LOCAL_UNAVAILABLE_MESSAGE,
        );
        // Not kept for a later press: the visitor was told, and drops again
        if (!local) this.pendingDrops.length = 0;
        return local;
      },
      (local) => {
        const files = this.pendingDrops.splice(0);
        local.toggleLocalFlights(this, files.length ? files : undefined);
      },
    );
  }

  /**
   * Fetch the feature bundle as up to DAY_MAX_FLIGHTS flights are first
   * selected, of those the filter shows (shownSelection): it draws their
   * profile from then on (ui/flightProfile.ts). A failed fetch is tried
   * again with the next selection, or as a replay of it opens, which
   * fetched the bundle itself.
   */
  private followFlightProfile(): void {
    let pending = false;
    const check = (): void => {
      const size = shownSelection(this).size;
      if (pending || !size || size > DAY_MAX_FLIGHTS) return;
      pending = true;
      void loadFeatures().then((features) => {
        pending = false;
        if (!features || !stop) return;
        stop();
        stop = null;
        if (!this.destroyed) features.followFlightProfile(this);
      });
    };
    let stop: (() => void) | null = this.store.subscribeKeys(
      [
        "selectedPathIds",
        "replayActive",
        "currentData",
        "selectedYear",
        "selectedAircraft",
      ],
      check,
    );
    check();
  }

  /**
   * Fade the bottom of a control column that has more below the fold.
   *
   * The columns are fixed, so in a window shorter than they are they scroll
   * themselves rather than with the page. The same treatment the statistics
   * panel gets: without it the column simply stops at the bottom of the
   * screen, as often as not through the middle of a row, and nothing says
   * the last control is still down there. Its groups are watched as well,
   * which the Layers title folds.
   */
  private followColumnScrollEnd(): void {
    for (const id of ["left-buttons", "right-buttons"]) {
      const column = domCache.get(id);
      if (!column) continue;
      this.columnScrollWatchers.push(watchScrollEnd(column, column.children));
    }
  }

  /**
   * The replay manager, fetching the feature bundle on first use. Resolves
   * with undefined when the bundle cannot be loaded.
   */
  async loadReplay(): Promise<ReplayManager | undefined> {
    if (!this.replayManager) {
      const features = await loadLazyBundle(
        loadFeatures,
        REPLAY_UNAVAILABLE_MESSAGE,
      );
      // Torn down while it loaded: nothing is left to replay on
      if (this.destroyed) return undefined;
      // Another caller may have finished the same load in the meantime
      this.replayManager ??= features
        ? new features.ReplayManager(this)
        : undefined;
    }
    return this.replayManager;
  }

  /**
   * The Wrapped manager, fetching the Wrapped bundle (not the feature
   * bundle) on first use
   */
  async loadWrapped(): Promise<WrappedManager | undefined> {
    if (!this.wrappedManager) {
      const wrapped = await loadLazyBundle(
        loadWrapped,
        WRAPPED_UNAVAILABLE_MESSAGE,
        WRAPPED_BUNDLE_MESSAGES,
      );
      // Torn down while it loaded: nothing is left to show it over
      if (this.destroyed) return undefined;
      this.wrappedManager ??= wrapped
        ? new wrapped.WrappedManager(this)
        : undefined;
    }
    return this.wrappedManager;
  }

  /**
   * The statistics panel's manager, fetching the Wrapped bundle, which
   * carries it, on first use (see ui/statsPanel.ts)
   */
  async loadStats(): Promise<StatsManager | undefined> {
    if (!this.statsManager) {
      const wrapped = await loadLazyBundle(
        loadWrapped,
        STATS_UNAVAILABLE_MESSAGE,
        WRAPPED_BUNDLE_MESSAGES,
      );
      // Torn down while it loaded: nothing is left to follow
      if (this.destroyed) return undefined;
      this.statsManager ??= wrapped
        ? new wrapped.StatsManager(this)
        : undefined;
    }
    return this.statsManager;
  }

  private setupEventHandlers(): void {
    if (!this.map) return;

    // Not for every frame of the replay's camera, which rests of its own
    // (see isReplayCameraMove)
    this.mapHandlers = {
      moveend: (e) => {
        if (!isReplayCameraMove(e)) this.stateManager.scheduleSave();
      },
      zoomend: (e) => {
        if (isReplayCameraMove(e)) return;
        this.stateManager.scheduleSave();
        this.airportManager.updateAirportMarkerSizes();
      },
      click: (e) => this.handleMapClick(e),
      touch: (e) => this.touchClock.note(e.originalEvent),
    };
    this.map.on("moveend", this.mapHandlers.moveend!);
    this.map.on("zoomend", this.mapHandlers.zoomend!);
    this.map.on("click", this.mapHandlers.click!);
    for (const type of TOUCH_CLOCK_EVENTS) {
      this.map.on(type, this.mapHandlers.touch!);
    }
  }

  /**
   * The one click handler of the map. Paths are pixels of a layer, not
   * objects with listeners of their own, so what a click means is decided
   * here: a flight under the pointer, or the map beside every flight.
   * Markers are DOM on top of the map, and MapLibre reports a click on one
   * as a click on the map: told by its target, it is none, and no marker
   * has to keep its clicks to itself. For the same reason no popup of the
   * app closes on a click by itself (`closeOnClick`), which would include
   * the click on the marker that has just opened it; they are closed from
   * here.
   */
  private handleMapClick(e: MapMouseEvent): void {
    const at = e.originalEvent.timeStamp;
    if (isOnMarker(e)) {
      this.airportClickAt = at;
      return;
    }
    if (at - this.airportClickAt < DOUBLE_TAP_MS) return;
    // The overview of the Wrapped dialog is this map, and it takes gestures
    // so it can be moved. A click there is none on the main map: it must
    // not change the selection behind the dialog, nor open the values of a
    // flight, whose popup would be a tab stop outside the dialog.
    if (this.wrappedVisible) return;

    const replay = this.replayState;
    if (this.replayActive) {
      // The colour layers are hidden during a replay; the only thing a
      // click on the map does is put the popups away
      this.airportManager.closePopup();
      if (replay.airplaneMarker?.isPopupOpen()) {
        replay.airplaneMarker.closePopup();
      }
      return;
    }

    const hit = this.layerManager.hitTest(e.point);
    // The tiles still show the data of before, so this may well be a click
    // on a flight. Acting on a guess would put away what the user has open;
    // doing nothing costs a second click at worst.
    if (hit === "stale") return;
    // From here on the click is acted on, and only then does it close what
    // a click on the map closes: an ignored click changes nothing at all
    const closes = this.airportManager.isPopupOpen();
    this.airportManager.closePopup();
    if (hit) {
      this.layerManager.onPathClick(
        hit,
        e.lngLat,
        this.touchClock.isTouchClick(e.originalEvent),
      );
      return;
    }
    // A click on the empty map puts the values a tap left away, and leaves
    // the selection alone, in share mode or not: a click that missed a
    // flight by a few pixels, or one that read the heat cloud, threw away
    // the flights someone had put together. The chip's Clear clears.
    this.layerManager.closeSegmentPopup();
    // One that put a popup away was for that
    if (!closes) {
      loadedExtras()?.hintAtPicking(this, e.point, pixelDistance);
    }
  }
}

defineStoreAccessors(MapApp.prototype);

/** Said in place of the map when initialization fails */
export const INIT_ERROR_MESSAGE =
  "The map could not start. Reload the page to try again.";

/**
 * Markup shown in place of the map when initialization fails, with the
 * reload it asks for: a site added to the home screen has no control of
 * its own for that
 */
export const INIT_ERROR_HTML =
  '<div class="init-error" role="alert"><p>' +
  INIT_ERROR_MESSAGE +
  '</p><button type="button" class="btn-surface control-btn">Reload</button></div>';

/**
 * Create the app, bind the controls and run the initial load. Exported so
 * the failure path can be exercised without a page load.
 */
export async function initMapApp(config: MapConfig): Promise<MapApp> {
  // The saved state of the flights the page shows, before anything reads it
  setLocalStateMode(!!config.localFlights);
  const app = new MapApp(config);
  window.mapApp = app;
  // The legend bar and the row chips paint --gradient-*, so publish the
  // ramps before anything that carries one is shown
  applyGradientTokens(document.documentElement);
  renderControlIcons();
  // Bind before the (long) initial load so early interactions are not lost
  bindActions(app);
  // Files dragged over the page go to Your flights, whose bundle draws the
  // sheet that says so (ui/fileDropWatch.ts)
  watchFileDrops(app, () =>
    loadLazyBundle(loadLocal, LOCAL_UNAVAILABLE_MESSAGE),
  );
  await app.initialize();
  // The extras bundle once the page has a moment: Copy link packs its
  // token with it in the moment of the press (UIToggles.shareLink)
  whenIdle(() => void loadExtras());
  return app;
}

/**
 * Whether the page opens a link someone copied (a share token, or the
 * long link of share mode with its intro): it names flights of the site,
 * and would pick those ids out of the visitor's own. The state the page
 * keeps in its own URL as the map moves is no such link.
 */
function opensSharedLink(): boolean {
  const params = new URLSearchParams(location.search);
  return params.has(SHARE_TOKEN_PARAM) || params.has(SHARE_INTRO_PARAM);
}

/**
 * Resolves once the stylesheets the page has are in. Chromium holds a module
 * script back until they are; Safari runs it without them, and a phone's
 * first view was fitted there without the heights of the bar and the summary
 * (startViewPadding), which cover its lower edge. The end of the page's load
 * stands in for one that failed before anybody listened, and has no sheet
 * either.
 */
function stylesLoaded(): Promise<unknown> {
  const links = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => !link.sheet && document.readyState !== "complete");
  return Promise.all(
    links.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve);
          link.addEventListener("error", resolve);
          window.addEventListener("load", resolve);
        }),
    ),
  );
}

/**
 * Start the app on the site's flights, or on the ones a visitor dropped
 * and asked to see (ui/localFlights.ts): their bundle then reads the
 * configuration of that dataset from the browser before the app starts,
 * and reopens its panel after the reload that switched the flights. A
 * shared link is to the site's flights, whoever follows it.
 */
export async function startApp(config: MapConfig): Promise<MapApp> {
  // Before the first wait: start.js takes a page without it for one whose
  // app did not run, and Your flights are waited for ahead of the app
  window.mapApp = undefined;
  const shared = opensSharedLink();
  // A shared link becomes the ordinary one before anything reads it: the
  // token is read here, its packing for Copy link is in the extras bundle
  resolveShareToken();
  if (followedUnreadLink()) showToast(UNREAD_LINK_MESSAGE, "error");
  // Before the bundles, which bring stylesheets of their own: Safari applies
  // none at first while another one is on its way
  await stylesLoaded();
  // The phone bundle has the phone's bar (MapApp.followMobileBar): a phone
  // asks for it while the rest of the start runs
  if (isPhoneLayout()) void loadPhone();
  const local = !shared && storedFlag(LOCAL_FLIGHTS_KEY);
  // The bundle is asked for the dataset, or only to reopen its panel after
  // the reload that went back to the site's flights
  const bundle =
    local || wantsReopen()
      ? await loadLazyBundle(loadLocal, LOCAL_UNAVAILABLE_MESSAGE)
      : null;
  const start = (local && (await bundle?.localStartConfig(config))) || config;
  const app = await initMapApp(start);
  bundle?.reopenAfterSwitch(app);
  return app;
}

/**
 * Log the failure and tell the user, in place of a map that never came.
 * The controls say it too: bound before the start, they said the flights
 * were still loading, which they never would.
 */
export function reportInitFailure(error: unknown): void {
  logError(error);
  // Only a message of the app's own replaces the generic one
  const unsupported = error instanceof UnsupportedBrowserError;
  const message = unsupported ? error.message : INIT_ERROR_MESSAGE;
  failStart(message);
  const mapEl = document.getElementById("map");
  if (mapEl) {
    mapEl.innerHTML = trustedHtml(INIT_ERROR_HTML);
    const notice = mapEl.firstElementChild!;
    // Set as text
    notice.firstElementChild!.textContent = message;
    const reload = notice.lastElementChild!;
    // A browser that lacks what the map needs lacks it after a reload too
    if (unsupported) reload.remove();
    else reload.addEventListener("click", RELOAD_ACTION.run);
  }
}

// Start the app when the page has set its configuration (map_config.js runs
// before this module); the unit tests import the module without one
if (typeof window !== "undefined" && window.MAP_CONFIG) {
  startApp(window.MAP_CONFIG).catch(reportInitFailure);
}

/**
 * Reset view - the view a first visit opens on, and the way back to it
 *
 * MapApp fits the map to it as it opens and hands the control and the
 * phone's sheet row here (its `resetView`, `resetViewReason` and so on).
 * It lives in the main bundle: the first view is measured with the map,
 * and the control has to say from the first paint whether it does anything.
 */
import type {
  JumpToOptions,
  LngLatBoundsLike,
  Map as MapLibreMap,
  PaddingOptions,
} from "maplibre-gl";
import type { MapApp } from "../mapApp";
import { createDefaultState } from "../state/store";
import { TOGGLE_KEYS } from "../state/toggles";
import type { CameraView } from "../types";
import { setUnavailableFor } from "../utils/buttonState";
import { isPhoneLayout } from "../utils/device";
import { MAP_MIN_ZOOM } from "../utils/constants";
import { domCache } from "../utils/domCache";
import { TILE_SIZE_PX, turnOf } from "../utils/geometry";
import {
  cssVar,
  endGesture,
  endRailSlide,
  toBounds,
} from "../utils/mapHelpers";
import { LngLat } from "../utils/maplibre";
import { lngLatOfMercator, mercatorX, mercatorY } from "../utils/mercator";
import { showToast } from "../utils/toast";
import { startFailure, STILL_LOADING_MESSAGE } from "./actions";
import { featurePart } from "./lazyBundles";
import { CONTROL_COLUMNS, mapChromePadding } from "./pathSelection";
import { headFor } from "./replayState";

/** Why Reset view is unavailable once the first load is over */
export const RESET_VIEW_DONE_MESSAGE =
  "Nothing to reset: the map shows the start view";

/**
 * Room around the flights, beyond the panels over the map, when the view is
 * fitted to all of them (startViewPadding). The heat's glow reaches about
 * 18 pixels (HEATMAP_RADIUS_PX) past the outermost fix, and at 30 the edge
 * of the map cut it off at the farthest airport.
 */
const START_VIEW_PADDING = 48;

/**
 * The padding of a fit to the start view: clear of the control columns, as
 * a selection's fit is. A flat 48 pixels left the tracks at the left edge
 * under the left column on a narrow window. The columns alone: the legend
 * and the chip come and go with the data and the selection, and counted,
 * Reset view landed on another camera than the first visit had. On a
 * phone clear as well of the bar and the summary over it, by their heights
 * in the stylesheet: the first view is fitted before they are on the page.
 */
export function startViewPadding(
  container: HTMLElement,
): Required<PaddingOptions> {
  // At overview width the search field is short. Use the fixed summary
  // and the filters to measure the two sides, even with Layers collapsed.
  const overview = document.querySelector(".flight-overview");
  const wide = overview && getComputedStyle(overview).position === "fixed";
  const padding = mapChromePadding(
    { getContainer: () => container },
    START_VIEW_PADDING,
    wide ? ".flight-overview, #right-buttons" : CONTROL_COLUMNS,
  );
  if (wide)
    padding.left = padding.right = Math.max(padding.left, padding.right);
  // Both stay plain px values: a calc() would read as 0 here
  if (isPhoneLayout())
    for (const name of ["--mobile-bar-h", "--summary-h"])
      padding.bottom += parseFloat(cssVar(name)) || 0;
  return padding;
}

/**
 * The least height of a window the start view is fitted to again, in
 * pixels: below it, as over the keyboard of a phone held sideways, the bar
 * and the padding leave so little that the fit is a view of the world. The
 * map's own limits move that one as the window grows, and it is none of the
 * start view any more.
 */
const REFIT_MIN_HEIGHT_PX = 240;

/**
 * Where the flat map holds a camera asked for at `center` and `zoom`: at
 * least the zoom at which the world fills its height, and no further north or
 * south than leaves the world's edge at the map's (what MapLibre calls its
 * constrain, which cameraForBounds leaves out). The start view of flights
 * around the world is one it moves.
 */
function heldCamera(map: MapLibreMap, camera: JumpToOptions): JumpToOptions {
  const { lng, lat } = camera.center as LngLat;
  const height = map.getContainer().clientHeight / TILE_SIZE_PX;
  const zoom = Math.max(camera.zoom!, MAP_MIN_ZOOM, Math.log2(height));
  // Half of the map, in the heights of the world
  const half = height / 2 ** zoom / 2;
  const y = mercatorY(lat);
  const held = Math.min(Math.max(y, half), 1 - half);
  const center =
    held === y
      ? camera.center!
      : new LngLat(...lngLatOfMercator(mercatorX(lng), held));
  return { ...camera, center, zoom };
}

/** The size of the window, to tell whether it has changed */
export const windowSize = (): string => `${innerWidth}x${innerHeight}`;

/** The start view of `app`, and Reset view, which goes back to it */
export class StartView {
  /**
   * Where the last fit to the start view takes the camera: the one of a
   * first visit, measured as the map opens, then that of every Reset view.
   * Undefined for a map that has no room to fit anything into.
   */
  private camera: JumpToOptions | undefined;
  /** The size of the window at that fit (windowSize) */
  private fittedTo = "";

  constructor(private readonly app: MapApp) {}

  /**
   * Go back to what a first visit shows: the newest year, every aircraft,
   * the heatmap and the airports, nothing selected or shared, no popup and
   * no cross-section, flat and north up over all the flights. It goes through
   * the year filter, so the dropdowns, the loaded data and the store change
   * together in one batch; the saved state and the link follow the store
   * and the camera as ever. Out of reach during a replay, like the
   * filters: the button is held (ONE_REPLAY_HELD_CONTROL_IDS) and the
   * phone's bar steps aside.
   */
  async resetView(): Promise<void> {
    const { app } = this;
    // Like Share mode with nothing selected: unavailable, and a press says why
    // (see syncResetButton)
    if (!this.canResetView()) {
      showToast(this.resetViewReason() ?? RESET_VIEW_DONE_MESSAGE);
      return;
    }
    const defaults = createDefaultState();
    const applied = await app.filterManager.filterByYear(
      app.defaultYear,
      () => {
        // A filter change keeps the flights it still shows; this one is
        // the start view, with nothing selected
        for (const key of [...TOGGLE_KEYS, "selectedAircraft"] as const) {
          app.store.set(key, defaults[key]);
        }
        // The one way to clear it; never held here, as a replay and the
        // hotspot tour hold Reset view as well (ui/heldControls.ts)
        app.pathSelection.clearSelection();
      },
    );
    // A reset happens whole or not at all. Replaced by a newer filter
    // change, the view is that change's now, camera included. Failed to
    // load, the loader has said so and the store is untouched; resetting
    // the rest over the old year would leave neither the view the visitor
    // had nor the one asked for, while leaving it all as it was keeps the
    // button available to try again.
    if (!applied) return;
    // They were opened on the view of before
    app.airportManager.closePopup();
    app.layerManager.closeSegmentPopup();
    const section = featurePart(app, "crossSection");
    if (section?.isOpen()) section.toggle();
    else app.crossSectionLine = "";
    // Measured first, as the fit itself does, and compared once it is over:
    // the moves of its animation end in the camera it aims at.
    const map = app.map;
    if (!map) return;
    // Also where only the camera had left the start view
    app.stateManager.unread = false;
    endGesture(map);
    // The statistics have closed with the rest
    endRailSlide(map);
    map.fitBounds(this.measure(map), {
      padding: startViewPadding(map.getContainer()),
      pitch: 0,
    });
    if (this.camera) headFor(app, { ...this.camera, pitch: 0 });
  }

  /** The bounds of the start view, and where a fit to them will end */
  measure(map: MapLibreMap, size = windowSize()): LngLatBoundsLike {
    const bounds = toBounds(this.app.config.bounds);
    this.fittedTo = size;
    const camera = map.cameraForBounds(bounds, {
      padding: startViewPadding(map.getContainer()),
    });
    this.camera = camera && heldCamera(map, camera);
    return bounds;
  }

  /**
   * Fit a map still on the start view to a window of another size, as a
   * phone turned has: at the zoom of the one held upright the flights ran
   * out of the one held sideways, and Reset view had nothing to reset. Not
   * while the flights of a link are to be framed (followLinkedFlights),
   * which a move of the map would end. A window too small for it
   * (REFIT_MIN_HEIGHT_PX) keeps the fit of before for the next size. So does
   * a map the statistics stand beside: fitted to what they leave of it, the
   * flights stood off the middle once they closed, which resizes the map and
   * fits it then.
   * @param size - The window the map has taken on the size of, which may
   *   have changed again since
   */
  refit(map: MapLibreMap, size: string): void {
    if (
      this.fittedTo === size ||
      map.isMoving() ||
      this.app.stateManager.unframed ||
      (!isPhoneLayout() && document.body.classList.contains("stats-open")) ||
      !this.isShown(map)
    )
      return;
    const { camera, fittedTo } = this;
    this.measure(map, size);
    if (this.camera && innerHeight >= REFIT_MIN_HEIGHT_PX) {
      map.jumpTo(this.camera);
    } else {
      this.camera = camera;
      this.fittedTo = fittedTo;
    }
  }

  /**
   * Whether Reset view can be pressed: once the first load is over, and
   * while it would change something
   */
  canResetView(): boolean {
    return this.resetViewReason() === null;
  }

  /** Why Reset view cannot be pressed now; null when it can */
  resetViewReason(): string | null {
    const failure = startFailure();
    if (failure) return failure;
    if (this.app.isInitializing) return STILL_LOADING_MESSAGE;
    return this.isReset() ? RESET_VIEW_DONE_MESSAGE : null;
  }

  /**
   * Whether `view` is where the last fit to the start view took the camera,
   * north up and flat. Compared within what a link rounds it to
   * (state/urlState.ts) and what the edge of the world in MapLibre is off
   * by from ours (heldCamera), so a link to the start view, or a reload of it,
   * still opens on it; a pan, a zoom, a turn or a tilt leaves it, and
   * Wrapped's round trip does not, nor a window of another size, to which
   * it is fitted again (refit).
   */
  isStartView(view: CameraView): boolean {
    const start = this.camera;
    if (!start) return false;
    const { center, zoom, bearing, pitch } = view;
    const target = start.center as LngLat;
    return (
      // The short way round: the map keeps its centre within 180 degrees,
      // where the middle of flights on both sides of there may lie beyond
      Math.abs(turnOf(center.lng, target.lng)) +
        Math.abs(center.lat - target.lat) <
        4e-6 &&
      Math.abs(zoom - start.zoom!) < 0.01 &&
      Math.abs(bearing) + Math.abs(pitch) < 0.2
    );
  }

  /** Whether `map` is at the start view now */
  private isShown(map: MapLibreMap): boolean {
    return this.isStartView({
      center: map.getCenter(),
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
    });
  }

  /**
   * Whether Reset view would change nothing: every key it sets has the
   * value it sets, and the camera is at the start view (isStartView). A
   * page whose year failed to load is not what a first visit shows, so
   * Reset view is the way to try again there.
   */
  isReset(): boolean {
    const { app } = this;
    const map = app.map;
    if (!map || !app.currentData) return false;
    const defaults = createDefaultState();
    return (
      app.selectedYear === app.defaultYear &&
      app.selectedAircraft === "all" &&
      app.selectedPathIds.size === 0 &&
      !app.crossSectionLine &&
      !featurePart(app, "crossSection")?.isOpen() &&
      TOGGLE_KEYS.every((key) => app[key] === defaults[key]) &&
      this.isShown(map)
    );
  }

  /**
   * Show Reset view unavailable while the page is what it would make of it,
   * or still loading, the way Share mode and Replay are: aria-disabled, which
   * the stylesheet dims, but still in the tab order. It runs for the keys
   * Reset view sets, the data (a first visit's year is only known with it),
   * the end of the first load and the end of every camera move, the fit's
   * own included (see MapApp.initializeManagers). A replay holds the button
   * (see holdControls), and closing it runs this again, as the
   * cross-section does as it opens and closes (it may be open without a
   * line). The phone's open sheet reads its Reset view row again at the
   * same moments.
   */
  syncResetButton(): void {
    if (this.app.replayActive) return;
    const button = domCache.get("reset-view-btn");
    if (button) {
      // Dimmed, its tooltip says why, as Share mode's does
      setUnavailableFor(button, this.resetViewReason());
    }
    this.app.mobileBar?.refreshSheet();
  }
}

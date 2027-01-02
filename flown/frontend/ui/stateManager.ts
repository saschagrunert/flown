/**
 * State Manager - Handles state persistence (localStorage, URL)
 */
import type { MapApp } from "../mapApp";
import type { StoreState } from "../state/store";
import {
  TOGGLE_KEYS,
  TOGGLES,
  type ToggleFlags,
  type ToggleKey,
} from "../state/toggles";
import type { MapCenter, SavedState } from "../types";
import { followedUnreadLink } from "../state/shareToken";
import { siteData } from "../state/siteData";
import {
  isPathId,
  isSupportedSchemaVersion,
  STATE_SCHEMA_VERSION,
  encodeStateToUrl,
  entryState,
  isSectionLine,
  MAX_QUERY_LENGTH,
  parseUrlParams,
  type EntryState,
} from "../state/urlState";
import { toMapBearing, toMapCenter, toMapPitch } from "../utils/geometry";
import { mapZoomToState } from "../utils/mapHelpers";
import { flightsKey, STATE_KEY } from "../state/localFlags";
import { userView } from "./replayState";

/**
 * Whether the page started on the visitor's flights (setLocalStateMode),
 * which decides the key for the page's lifetime: the flag in localStorage
 * is what the next start reads, and a shared link opens on the site's
 * flights whatever it says, another tab may flip it, and the switch
 * itself sets it before the page unloads and saves.
 */
let localMode = false;

/** Told once at start, from the configuration the app starts with */
export function setLocalStateMode(local: boolean): void {
  localMode = local;
}

/**
 * Storage key of the map at this location. Every page of an origin shares
 * one localStorage, so two maps published side by side (user.github.io/a/
 * and /b/) would otherwise restore each other's year, view and selection.
 * The key names the page's directory, which index.html and its folder share;
 * a map at the root of its origin uses the bare key. A page that shows the
 * flights a visitor dropped (ui/localFlights.ts) keeps a state of its own
 * under `:local`: the year, the aircraft and the selection of one set of
 * flights name none of the other's (flightsKey in state/localFlags.ts).
 */
export function storageKey(
  pathname: string = window.location.pathname,
  local: boolean = localMode,
): string {
  return flightsKey(STATE_KEY, local, pathname);
}

/**
 * What a session keeps of the store: the filters, every toggle and the
 * line of the cross-section
 */
const PERSISTED_KEYS: readonly (keyof StoreState)[] = [
  "selectedYear",
  "selectedAircraft",
  "selectedPathIds",
  ...TOGGLE_KEYS,
  "crossSectionLine",
];

/** The keys that only open a panel, or turn to another tab of one */
const PANEL_KEYS: ReadonlySet<keyof StoreState> = new Set([
  "statsPanelVisible",
  "flightListVisible",
  "wrappedVisible",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Pick the known, correctly typed fields of a candidate state object.
 * Unknown keys and values of the wrong type are dropped.
 */
export function sanitizeSavedState(candidate: unknown): SavedState {
  const result: SavedState = {};
  if (!isRecord(candidate)) return result;

  if (typeof candidate["selectedYear"] === "string") {
    result.selectedYear = candidate["selectedYear"];
  }
  if (typeof candidate["selectedAircraft"] === "string") {
    result.selectedAircraft = candidate["selectedAircraft"];
  }
  const zoom = candidate["zoom"];
  if (typeof zoom === "number" && isFinite(zoom)) {
    result.zoom = zoom;
  }
  // The rule of the links (parseUrlParams): a centre the map cannot take is
  // dropped and the rest of the state kept, here and in `loadMapState`
  const center = candidate["center"];
  if (isRecord(center)) {
    const point = toMapCenter({ lat: center["lat"], lng: center["lng"] });
    if (point) result.center = point;
  }
  // Absent from every state saved before the map could turn, which leaves
  // those north up and flat
  const bearing = toMapBearing(candidate["bearing"]);
  if (bearing !== null) result.bearing = bearing;
  const pitch = toMapPitch(candidate["pitch"]);
  if (pitch !== null) result.pitch = pitch;
  for (const key of TOGGLE_KEYS) {
    const value = candidate[key];
    if (typeof value === "boolean") {
      result[key] = value;
    }
  }
  const line = candidate["crossSectionLine"];
  if (isSectionLine(line)) result.crossSectionLine = line;
  // Path ids are only meaningful when they were written with an id scheme
  // this build reads; older payloads refer to different flights. Schema 4
  // only changed how a link spells the ids, so a selection saved as 3 still
  // names the same flights and is kept (see urlState).
  const pathIds = candidate["selectedPathIds"];
  if (
    Array.isArray(pathIds) &&
    isSupportedSchemaVersion(candidate["schemaVersion"])
  ) {
    result.selectedPathIds = pathIds.filter(isPathId);
  }
  return result;
}

export class StateManager {
  private app: MapApp;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Store keys that changed since the state was restored */
  private changed = new Set<keyof StoreState>();
  /**
   * Whether the page was opened from a link to shared flights (see
   * takeShareIntro) and still shares them: the sender's flights in share
   * mode, which the visitor's next visit without a link opened on as if
   * they were theirs. Nothing is saved for that visit until share mode
   * ends; the link in the address bar follows the state as ever. Kept in
   * the history's entry (updateUrl): the intro's mark is off the link by
   * the time the page is reloaded, or a phone brings back a tab it dropped,
   * and the sender's flights would be saved as the visitor's then.
   */
  visiting = entryState().visiting === true;
  /**
   * Whether the page opened from a copied link (resolveShareToken), or on
   * the defaults in place of one that could not be read, and the visitor
   * has changed nothing since but the panel they look at: the view they
   * saved must not go for one they only followed a link to, nor for
   * defaults they never asked for. Kept in the history's entry, as a reload
   * finds an ordinary link in the address bar.
   *
   * The visitor's: a move of the map by hand (onHandMove) or by a control
   * (Reset view, the compass, the search), a pick in the filters
   * (runAction), taking the map over from the hotspot tour, and any change
   * of a key saved, but for those of the app: what the first load sets,
   * what Wrapped, a replay or the tour changes for as long as it runs, and
   * a switch the app takes back itself (changeBy).
   */
  unread = entryState().unread === true;
  /** Whose change is being made, where somebody says so (changeBy) */
  private byVisitor: boolean | null = null;
  /**
   * Whether the state of the page came from its address (loadState). A
   * link may leave its view out, and then opens on its flights
   * (followLinkedFlights); the state of the last visit leaves it out where
   * the visitor was on the start view (forNextVisit), and opens there.
   */
  linked = false;
  /**
   * Whether the flights of such a link are still to be brought into view,
   * once they have loaded. The start view the map is on meanwhile is
   * nobody's: neither the address nor Copy link names it, or a reload would
   * take it for the view of the link.
   */
  unframed = false;

  constructor(app: MapApp) {
    this.app = app;

    // A change made just before the page goes away would still be waiting
    // for the debounce, and nothing runs once the page is gone
    window.addEventListener(
      "pagehide",
      () => {
        if (this.saveTimer !== null) this.flush();
      },
      { signal: app.signal },
    );

    for (const key of PERSISTED_KEYS) {
      app.store.subscribe(key, () => {
        this.changed.add(key);
        // The first load sets keys of its own accord, and a look at a panel
        // is no choice of what is behind it. Nor is the line of a
        // cross-section that closes for a replay.
        if (
          (this.byVisitor ?? !app.isInitializing) &&
          !PANEL_KEYS.has(key) &&
          !(key === "crossSectionLine" ? app.mapHeld : app.wrappedVisible)
        )
          this.unread = false;
        // A year picked since is a choice, and so are all years after it
        if (app.selectedYear !== "all") app.yearStandsIn = false;
        this.scheduleSave();
      });
    }
  }

  /**
   * Make a change to the store and say whose it is, for `unread`: the
   * visitor's while the flights load, when every other one is the load's,
   * or the app's own after that, when every other one is the visitor's.
   */
  changeBy(visitor: boolean, change: () => void): void {
    this.byVisitor = visitor;
    try {
      change();
    } finally {
      this.byVisitor = null;
    }
  }

  /** Drop the pending save, if any */
  cancelSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /**
   * A panel flag as it is to be saved. The statistics reopen once the data
   * has loaded and Wrapped half a second after that, while the restore
   * itself already schedules a save: until the store has a say, a save (or
   * a share, which flushes one) writes what was restored, not "closed".
   * MapApp drops a restored flag it gave up on.
   */
  private panelVisible(key: ToggleKey): boolean {
    return (
      (!this.changed.has(key) && this.app.savedState?.[key] === true) ||
      this.app[key]
    );
  }

  scheduleSave(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveMapState();
    }, 300);
  }

  /**
   * Save right now instead of after the debounce. Only the share action
   * needs this: it reads the URL the moment the user asks for it, or the
   * state saved, which it returns (none without a map).
   */
  flush(): SavedState | undefined {
    this.cancelSave();
    return this.saveMapState();
  }

  saveMapState(): SavedState | undefined {
    if (!this.app.map) return;

    // While Wrapped has the map fitted to all the data, the view worth
    // keeping is the one the user had before, and so it is while the
    // replay's chase view flies the map along a flight. The `?.` is for
    // both living in lazily loaded bundles: before one has ever been opened
    // there is no saved view either way. The hotspot tour keeps the user's
    // globe, 3D and heatmap switches with its view, which it changes for a
    // while.
    const tour = this.app.tourView;
    const kept: Partial<ToggleFlags> = tour ?? {};
    const view =
      this.app.wrappedManager?.userMapView() ??
      tour ??
      this.app.replayManager?.userMapView() ??
      // Not what the replay of every flight made of it for a while, nor a
      // place on the way back to it
      userView(this.app)!;
    // Panning across the antimeridian takes the longitude past 180. The
    // wrapped one is the same place, and what a link is expected to carry;
    // wrapped by the rule a saved centre is read back with. The map's own
    // centre always passes it.
    const center: MapCenter = toMapCenter(view.center) ?? view.center;
    const state: SavedState = {
      schemaVersion: STATE_SCHEMA_VERSION,
      center,
      // Saved state and links keep the zoom unit they have always had, one
      // above the map's, so a link shared before the map library changed
      // still shows the same area. MapApp converts back on restore.
      zoom: mapZoomToState(view.zoom),
      bearing: view.bearing,
      pitch: view.pitch,
      selectedYear: this.app.selectedYear,
      selectedAircraft: this.app.selectedAircraft,
      selectedPathIds: Array.from(this.app.selectedPathIds),
      crossSectionLine: this.app.crossSectionLine,
      // Replay state is not persisted: too complex to restore reliably
    };
    for (const toggle of TOGGLES) {
      state[toggle.key] =
        "panel" in toggle
          ? this.panelVisible(toggle.key)
          : (kept[toggle.key] ?? this.app[toggle.key]);
    }
    if (this.unframed) {
      delete state.center;
      delete state.zoom;
    }
    // Before the list of years is in, "all" only holds the newest one's
    // place in the store: the dropdown names that one, which a state
    // without a year opens on
    if (!this.app.defaultYear && !this.app.restoredYearFromState) {
      delete state.selectedYear;
    }
    try {
      if (!(this.visiting &&= this.app.isolateSelection) && !this.unread) {
        const next = this.forNextVisit(state, this.app.isStartView(view));
        localStorage.setItem(storageKey(), JSON.stringify(next));
      }
    } catch (_e) {
      // Silently fail if localStorage is not available
    }

    // Update URL to reflect current state (for shareable links). Not on
    // the visitor's own flights, which no link carries: their registrations,
    // their flight ids and where they flew would stay in the history and
    // in a browser's sync, for nothing (Copy link refuses there). Their
    // address is the page's alone, whatever it started with.
    this.updateUrl(localMode ? {} : state);
    return state;
  }

  /**
   * What of `state` the next visit opens on. The year and the view a first
   * visit has are left out, so the next one has its own: saved as the page
   * opened, they held a visitor who had pressed nothing on last year once
   * the site had flights of a new one. A selection and an aircraft are of
   * the year they were picked in, and keep it. The address names both, as
   * it is to show what it was copied from; Copy link may leave the view to
   * the flights selected (UIToggles.shareLink).
   */
  private forNextVisit(state: SavedState, startView: boolean): SavedState {
    const { defaultYear, yearStandsIn } = this.app;
    const next = { ...state };
    if (
      (yearStandsIn ||
        // Without the list, all years are no site's newest
        ((siteData.metadata || defaultYear !== "all") &&
          state.selectedYear === defaultYear)) &&
      state.selectedAircraft === "all" &&
      !state.selectedPathIds?.length
    ) {
      delete next.selectedYear;
    }
    if (startView) {
      delete next.center;
      delete next.zoom;
      delete next.bearing;
      delete next.pitch;
    }
    return next;
  }

  loadMapState(): SavedState | null {
    try {
      const saved = localStorage.getItem(storageKey());
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        const state = sanitizeSavedState(parsed);
        // A view that did not survive the check is no reason to lose the
        // year, the selection and the layers saved with it: without a centre
        // the map opens on the bounds of the data, as it does without any
        // saved state. Only an entry nothing is left of counts as corrupt.
        return Object.keys(state).length > 0 ? state : null;
      }
    } catch (_e) {
      // Silently fail if localStorage is not available or data is corrupt
    }
    return null;
  }

  /**
   * Whether the flights shown are still the sender's, whose link the page
   * opened on (visiting): the chip and the totals call them shared then,
   * rather than speak to the visitor as the one who shares them.
   */
  get received(): boolean {
    return this.visiting && this.app.isolateSelection;
  }

  /**
   * Update browser URL without reloading page
   * @param state - Current state object
   */
  updateUrl(state: SavedState): void {
    let urlParams = encodeStateToUrl(state);
    const long = urlParams.length > MAX_QUERY_LENGTH;
    if (long) {
      urlParams = encodeStateToUrl({
        ...state,
        selectedPathIds: [],
        isolateSelection: false,
      });
    }
    const newUrl = urlParams ? "?" + urlParams : window.location.pathname;
    // Of this visit, for the reload of it (see EntryState)
    const { visiting, unread } = this;
    const entry: EntryState | null =
      visiting || unread || long
        ? { visiting, unread, state: long ? state : undefined }
        : null;

    // Use replaceState to avoid adding to browser history on every change
    try {
      history.replaceState(entry, "", newUrl);
    } catch (_e) {
      // Silently fail if history API is not available
    }
  }

  /**
   * Load state with priority: URL params > localStorage > defaults
   * @returns State object to restore, or null
   */
  loadState(): SavedState | null {
    // Priority 1: URL parameters
    const urlState = parseUrlParams(
      new URLSearchParams(window.location.search),
    );
    if (urlState && Object.keys(urlState).length > 0) {
      const validated = sanitizeSavedState({
        ...urlState,
        // parseUrlParams only returns path ids that carried a current sv
        schemaVersion: STATE_SCHEMA_VERSION,
        ...entryState().state,
      });
      if (Object.keys(validated).length > 0) {
        this.linked = true;
        return validated;
      }
    }

    // Priority 2: localStorage, but not after a shared link that could not
    // be read: the visitor's own view would pass for what was shared
    return followedUnreadLink() ? null : this.loadMapState();
  }
}

/**
 * App Initializer - Handles initial data loading and airport marker creation
 * Extracted from MapApp to reduce file size and improve modularity
 */

import { Marker } from "./utils/maplibre";
import {
  airportControl,
  codeOwnerAt,
  onChipKey,
  createAirportElement,
  setAirportElementHome,
} from "./features/airports";
import { setUnavailable, setUnavailableFor } from "./utils/buttonState";
import { isValidYear } from "./services/dataLoader";
import { domCache } from "./utils/domCache";
import { applyMetricColors } from "./utils/htmlGenerators";
import { createActivationFilter, toLngLat } from "./utils/mapHelpers";
import {
  announceStatus,
  dismissToast,
  RELOAD_ACTION,
  showToast,
} from "./utils/toast";
import { NO_CODE_LABEL } from "./ui/airportLabels";
import { NO_DATA_MESSAGE, NO_TIMING_MESSAGE } from "./ui/actions";
import { fitSpeedScale } from "./ui/filterManager";
import { featurePart } from "./ui/lazyBundles";
import type { MapApp } from "./mapApp";
import type { Airport, AirportMarker, Metadata } from "./types";

/** Said, with a Retry, when metadata.json could not be loaded */
export const YEARS_FAILED_MESSAGE = "The list of years is unavailable";

/** Said, with a Retry, when airports.json could not be loaded */
export const AIRPORTS_FAILED_MESSAGE = "Could not load the airports";

/**
 * Populate the year dropdown and make sure the selected year exists.
 * A restored/URL year that is not available falls back to the latest year
 * (with a toast) so the select never ends up blank. The page ships with
 * the latest year as an option, and a restored one may have one of its own
 * (see restoreState in ui/stateRestore.ts), which the list replaces: the
 * dropdown named the year it opens on from the start. A year picked from
 * those before the list came is the one taken: the bound handler leaves
 * the pick to the first load (see runAction), and the list replaced it.
 * @param app - The MapApp instance to operate on
 * @param availableYears - Years listed in the metadata
 */
export function resolveYearSelection(
  app: MapApp,
  availableYears: number[],
): void {
  const select = domCache.get("year-select", HTMLSelectElement);
  const available = (year: string): boolean =>
    year === "all" || availableYears.some((known) => String(known) === year);

  let picked: string | null = null;
  if (select) {
    // What the dropdown showed from the start: the restored year, or the
    // one the template marks as selected
    const shown = app.restoredYearFromState
      ? app.selectedYear
      : shippedYear(select);
    if (select.value !== shown) picked = select.value;
    fillYears(select, availableYears);
  }

  const latestValue = latestYear(availableYears);
  app.defaultYear = latestValue;

  let year = app.selectedYear;
  if (picked !== null && available(picked)) {
    year = picked;
  } else if (year === "all") {
    // Default to the latest year only if no saved state exists
    if (!app.restoredYearFromState) year = latestValue;
  } else if (!available(year)) {
    // Only a year is said back: a link may carry any text, which a toast of
    // the site would say as its own
    showToast(
      (isValidYear(year) ? "Year " + year : "The year of this link") +
        " is not available, showing " +
        (availableYears.length > 0 ? latestValue : "all years"),
      "info",
    );
    year = latestValue;
  }

  // The dropdown before the store: the Filter sheet mirrors the dropdown
  // and reads it as soon as the store announces the year
  if (select) select.value = year;
  app.selectedYear = year;
}

/** The year the template marks as selected, the newest; "all" for none */
function shippedYear(select: HTMLSelectElement): string {
  return (
    select.querySelector("option[selected]")?.getAttribute("value") ?? "all"
  );
}

/** The newest of `years`, "all" for none: the year a first visit opens on */
function latestYear(years: number[]): string {
  return years.length > 0 ? Math.max(...years).toString() : "all";
}

/** Put the years of the metadata after "All years" in the dropdown */
function fillYears(select: HTMLSelectElement, years: number[]): void {
  select.length = 1;
  // With the value written out: an option's value falls back to its text,
  // but only as a property, and what reads the attribute found none
  for (const year of years) {
    select.add(new Option(String(year), String(year)));
  }
}

/** Apps whose restored speed layer waits for late metadata (see applyMetadata) */
const speedLayerHeld = new WeakSet<MapApp>();

/**
 * Take in metadata.json: the years of the dropdown, the model names and
 * whether there are speeds, which the speed layer and the replay need.
 * Null is a first load without it, which shows the year the dropdown names.
 * Metadata that comes after that (see loadInitialData) gives the dropdown
 * its years and leaves it on the one it shows, which is on the map or
 * loading.
 */
function applyMetadata(app: MapApp, metadata: Metadata | null): void {
  const select = domCache.get("year-select", HTMLSelectElement);
  if (!metadata) {
    // The page itself names a year: the one the link or the last visit had,
    // one picked since, or the newest, which it ships with and has loaded
    // ahead. Not over the flights a visitor dropped (dataSource), whose
    // years are not the site's: all of them, as on a site without a year.
    const shipped = select ? shippedYear(select) : "all";
    app.defaultYear = app.config.dataSource ? "all" : shipped;
    let year = select?.value || "all";
    if (!app.restoredYearFromState && year === shipped) {
      year = app.defaultYear;
      // Nobody asked for all years then
      app.yearStandsIn = year === "all";
    }
    if (select) select.value = year;
    app.selectedYear = year;
  } else if (app.defaultYear) {
    // The page went without it before
    app.defaultYear = latestYear(metadata.available_years);
    if (select) {
      const shown = select.value;
      fillYears(select, metadata.available_years);
      select.value = shown;
      // A year the site does not have, which failed to load as well
      if (select.selectedIndex < 0) {
        select.value = app.currentData ? app.selectedYear : app.defaultYear;
      }
    }
    app.syncResetButton();
  } else {
    resolveYearSelection(app, metadata.available_years);
  }

  // The statistics are computed from the loaded paths; the metadata only
  // adds the model names that aircraft.json knows
  if (metadata) {
    app.aircraftModels = metadata.aircraft_models ?? {};
  }

  // Load groundspeed range from metadata; exports without timestamps have
  // no groundspeeds at all, and then no speed layer and no replay. Settled
  // before the dataset is published, which draws the layers.
  const hasTimingData = metadata !== null && metadata.max_groundspeed_knots > 0;
  app.hasTimingData = hasTimingData;

  // A restored speed layer has no speeds to draw. Its button is unavailable
  // below, and an unavailable button cannot be released, so the store is
  // put right here rather than restoring an empty layer that shows as
  // pressed over a legend with placeholder labels.
  // Without the metadata it is only not known yet: the speed layer comes
  // back with late metadata that has speeds, unless altitude took its place.
  if (!hasTimingData && app.airspeedVisible) {
    app.airspeedVisible = false;
    if (!metadata) speedLayerHeld.add(app);
  }

  if (hasTimingData) {
    app.airspeedRange = app.metadataAirspeedRange = {
      min: metadata.min_groundspeed_knots,
      max: metadata.max_groundspeed_knots,
    };
    // Over the flights already on the map, when it came after them
    if (app.currentData) fitSpeedScale(app, app.currentData);
    if (speedLayerHeld.delete(app) && !app.altitudeVisible) {
      app.stateManager.changeBy(false, () => {
        app.airspeedVisible = true;
      });
    }
  }

  // The speed layer is unavailable without timing data (e.g., Charterware
  // files without per-point timestamps won't have speed data); altitude
  // still works, from the coordinates. aria-disabled rather than disabled,
  // so the button stays reachable and says why (#airspeed-reason), and a
  // click on it as well (UIToggles.toggleAirspeed). The pressed state
  // follows the store (see setupButtonSync); only this is owned here.
  const airspeedBtn = domCache.get("airspeed-btn");
  if (airspeedBtn) {
    // Dimmed, its tooltip says why rather than what it would colour
    setUnavailableFor(airspeedBtn, hasTimingData ? null : NO_TIMING_MESSAGE);
    if (hasTimingData) airspeedBtn.removeAttribute("aria-describedby");
    else airspeedBtn.setAttribute("aria-describedby", "airspeed-reason");
  }
}

/**
 * Load initial data including airports, metadata, and path data
 * @param app - The MapApp instance to operate on
 */
export async function loadInitialData(app: MapApp): Promise<void> {
  colorSegmentPopups(app.signal);
  const airports = followIndexFile(
    app,
    AIRPORTS_FAILED_MESSAGE,
    (quiet) => app.dataManager.loadAirports(quiet),
    (list) => showAirportMarkers(app, list),
  );
  // Populates the year dropdown and validates the selected year
  const years = followIndexFile(
    app,
    YEARS_FAILED_MESSAGE,
    (quiet) => app.dataManager.loadMetadata(quiet),
    (metadata) => applyMetadata(app, metadata),
  );
  // From the start, so the legends wait for the first dataset
  const failure = followLoadFailure(app, { airports, years });

  // Both are preloaded by the template; asked for together so that neither
  // waits for the other when they are not. Nor do the flights wait for the
  // airports, which usually come first: one stalled request kept flights
  // that had long loaded off the map. What nobody waits for is quiet: the
  // loading indicator would stand over the flights until it came.
  void airports.load(true);
  if (!(await years.load())) {
    if (app.signal.aborted) return;
    applyMetadata(app, null);
    // Asked for again meanwhile: the page went without years, speeds and
    // model names for the rest of the session. So does a load of all years
    // (DataLoader), and what either brings is taken in.
    app.dataManager.onMetadata = years.take;
    void years.load(true);
  }

  // Load the selected year's data; currentData is the single source of
  // path_info and path_segments for all managers. The layers, the
  // statistics panel and the airport markers follow it through their store
  // subscriptions; one flush, so nobody sees the dataset with a selection
  // it does not have or an aircraft filter it has no flights for. A
  // failure is said by the panel on the map, with its Retry, and not by a
  // toast as well (see followLoadFailure).
  await app.filterManager.loadShownYear();
  failure.settle();

  // Set initial airport marker sizes
  app.airportManager.updateAirportMarkerSizes();

  // Restore stats panel visibility, over flights only: without them the
  // rail opened on zeros (see followLoadFailure). Given up on, the flag
  // goes, as Wrapped's does in MapApp: the saves and Copy link kept
  // writing the statistics open while the rail was closed (see
  // StateManager.panelVisible), and a Retry that loads does not open it.
  if (app.savedState?.statsPanelVisible && app.currentData) {
    app.statsPanelVisible = true;
  } else if (app.savedState) {
    delete app.savedState.statsPanelVisible;
  }
}

/**
 * Put the markers of `airports` on the map. None shows until the dataset
 * says which airports its flights used: a first load that failed left the
 * dots of every year on the map, unlabelled. Over flights that are there
 * already they get the size of the zoom, the home base and the labels. The
 * rest reads the airports from state/siteData.ts: the search and the tour as
 * they need them, and what is drawn from them already (the statistics,
 * Wrapped, the profile) again once they are taken in (followIndexFile).
 */
function showAirportMarkers(app: MapApp, airports: Airport[]): void {
  createAirportMarkers(app, airports);
  app.airportManager.showAirports();
  if (!app.currentData) return;
  app.airportManager.updateAirportPopups();
  app.airportManager.updateAirportMarkerSizes();
}

/** One of the two index files, see followIndexFile */
interface IndexFile<T> {
  /**
   * Load it; resolves to whether it is there. The loading indicator shows
   * it unless it is `quiet`, for a load nobody waits for.
   */
  load: (quiet?: boolean) => Promise<boolean>;
  /** Take it in, if it is not yet: whoever else loaded it hands it over */
  take: (file: T) => void;
  /** Load it once more while it is missing (see load), null otherwise */
  again: (quiet?: boolean) => Promise<boolean> | null;
}

/**
 * Follow airports.json or metadata.json, which the flights show without: a
 * failure is said over flights, the first load's or those of a year picked
 * later, with a Retry, and once per failure rather than at every load. One
 * load at a time: a double click on the toast's Retry, which stays
 * clickable while it fades, ran two.
 * @param message - What the toast says while it is missing
 * @param request - Asks for the file; null when it could not be loaded.
 *   Asked twice at a time, it is one request (DataLoader)
 * @param apply - Takes the file in, whenever it comes
 */
function followIndexFile<T>(
  app: MapApp,
  message: string,
  request: (quiet: boolean) => Promise<T | null>,
  apply: (file: T) => void,
): IndexFile<T> {
  let here = false;
  let said = false;
  let loading: Promise<boolean> | null = null;
  /** Whether the load under way is a quiet one */
  let quietly = false;
  const take = (file: T): void => {
    if (here) return;
    here = true;
    if (said) dismissToast(message);
    apply(file);
    // The rail named the airports and the aircraft and counted the
    // countries without it, an open Wrapped its destinations and the
    // selection chip the route of a flight; the profile took the ground
    // around the fields for low flying
    app.statsManager?.refresh();
    app.wrappedManager?.refresh();
    app.pathSelection.updateSelectionChip();
    featurePart(app, "flightProfile")?.refresh();
  };
  const load = (quiet = false): Promise<boolean> => {
    if (!loading) quietly = quiet;
    else if (quietly && !quiet) {
      // A Retry waits for the quiet load under way, which goes on the
      // indicator: the map would be empty without a word until it ended
      quietly = false;
      void request(false);
    }
    return (loading ??= request(quiet)
      .then((file) => {
        // A new failure, which flights on the map say again
        if (!file) said = false;
        else if (!app.signal.aborted) take(file);
        return here;
      })
      .finally(() => {
        loading = null;
        say();
      }));
  };
  const say = (): void => {
    if (here || said || loading || !app.currentData || app.signal.aborted) {
      return;
    }
    said = true;
    showToast(message, "error", { label: "Retry", run: () => void load() });
  };
  app.store.subscribe("currentData", say, { signal: app.signal });
  return { load, take, again: (quiet) => (here ? null : load(quiet)) };
}

/**
 * The controls of what is made of the flights (NEED_DATA in ui/actions.ts),
 * shown unavailable while a load left the map without any. The rail's
 * collapse button is not one: it closes the statistics. A test holds the
 * two lists to the template.
 */
export const NEED_DATA_CONTROL_IDS = [
  "stats-btn",
  "wrapped-btn",
  "replay-all-btn",
  "hotspot-tour-btn",
  "cross-section-btn",
  "export-btn",
];

/**
 * Say on the map itself that the first load left it without flights, and
 * offer to load them again. Otherwise the page was an empty map whose
 * dropdown named the year, with a toast that went after four seconds. What
 * failed is said there, and only there, while the map has no flights (see
 * DataManager.failureNote): a toast beside it said it a second time.
 * @param app - The MapApp instance to operate on
 * @returns `settle` says the first load is over, before which nothing is
 *   shown
 */
function followLoadFailure(
  app: MapApp,
  index: { airports: IndexFile<Airport[]>; years: IndexFile<Metadata> },
): { settle: () => void } {
  const panel = domCache.get("map-empty");
  const retryButton = domCache.get("map-empty-retry");
  const text = panel?.querySelector("p");
  // Heard as the toast's was, which the panel's text is not: when it is
  // written on the panel on screen, or when the panel comes up with it. A
  // load of all years that brings some years hides it unseen, and the
  // data manager puts what failed into a toast, which is heard itself.
  const say = (): void => {
    if (text?.textContent) announceStatus(text.textContent);
  };
  /** The Reload a load asked for, which its button does in place of Retry */
  let press: (() => unknown) | undefined;
  app.dataManager.failureNote = (message, action) => {
    if (text) text.textContent = message;
    // The site was published again since the page was loaded (DataManager):
    // a Retry would fetch the same out-of-date files
    if (action === RELOAD_ACTION) {
      press = action.run;
      retryButton!.ariaLabel = retryButton!.lastElementChild!.textContent =
        action.label;
    }
    if (panel && !panel.hidden) say();
  };
  let settled = false;
  let retrying = false;
  /** Set while the controls of NEED_DATA_CONTROL_IDS say there is no data */
  let blocked = false;
  /** Their titles from before, given back with the data */
  const titles = new Map<HTMLElement, string>();
  const sync = (): void => {
    // The colour legends stand for nothing while there is none (styles.css)
    document.body.classList.toggle("no-data", !app.currentData);
    // A click on one says so (runAction); a Retry under way still has none
    if (blocked !== (settled && !app.currentData)) {
      blocked = !blocked;
      document.body.classList.toggle("flights-failed", blocked);
      for (const id of NEED_DATA_CONTROL_IDS) {
        const control = domCache.get(id);
        if (!control) continue;
        if (blocked) titles.set(control, control.title);
        setUnavailable(
          control,
          blocked,
          blocked ? NO_DATA_MESSAGE : (titles.get(control) ?? control.title),
        );
      }
      app.mobileBar?.syncTabs();
      app.mobileBar?.refreshSheet();
    }
    if (!panel) return;
    // A year picked from the dropdown meanwhile has the loading indicator
    // to say it is loading, as a Retry has
    const hide =
      !settled ||
      retrying ||
      app.filterManager.loading ||
      app.currentData !== null;
    // Its own Retry is what hides it, and would take the focus with it
    if (hide && panel.contains(document.activeElement)) {
      app.map?.getCanvas().focus();
    }
    const appears = panel.hidden && !hide;
    panel.hidden = hide;
    if (appears) say();
    // The one thing to do on the page then, so the keyboard is taken to
    // it, unless the focus was put somewhere else meanwhile: the map's
    // canvas is where the Retry left it
    const focused = document.activeElement;
    if (
      appears &&
      (focused === null ||
        focused === document.body ||
        focused === app.map?.getCanvas())
    ) {
      retryButton?.focus();
    }
  };
  const retry = async (): Promise<void> => {
    if (retrying) return;
    // What they said is being acted on; a new failure says so again. Only
    // the failures of loads: another error on screen is still true.
    app.dataManager.dismissFailures();
    retrying = true;
    sync();
    try {
      // The index files as well, when they failed with the flights, which
      // wait for the list of years alone, as on the first load. Failed
      // again under flights that came, they say so as they did then.
      void index.airports.again(true);
      const loading = index.years.again();
      if (loading) await loading;
      await app.filterManager.loadShownYear();
    } finally {
      retrying = false;
      sync();
    }
  };
  retryButton?.addEventListener("click", () => void (press ?? retry)(), {
    signal: app.signal,
  });
  // Back online, the flights are asked for without a press, as the base map
  // is, unless something loads already or it takes a reload
  window.addEventListener(
    "online",
    () => {
      if (settled && !app.currentData && !press && !app.filterManager.loading) {
        void retry();
      }
    },
    { signal: app.signal },
  );
  app.filterManager.onLoadChange = sync;
  app.store.subscribe("currentData", sync);
  sync();
  return {
    settle: () => {
      settled = true;
      sync();
    },
  };
}

/**
 * Colour the segment popups and tooltips as they are written into the
 * map. They carry their colours as data, since the CSP allows no style
 * attribute (see applyMetricColors); the observer runs before the next
 * paint, so they never show uncoloured. It stops with `signal`.
 */
export function colorSegmentPopups(signal: AbortSignal): void {
  const container = domCache.get("map");
  if (!container) return;
  const observer = new MutationObserver((records) => {
    for (const { target } of records) applyMetricColors(target as Element);
  });
  observer.observe(container, { childList: true, subtree: true });
  signal.addEventListener("abort", () => observer.disconnect());
}

/**
 * Create the airport markers and put them on the map.
 * The popup content and the home-base class are filled in by AirportManager
 * once the path data is loaded, so no marker ever shows a flight count that
 * the current filter contradicts.
 * @param app - The MapApp instance to operate on
 * @param airports - Array of airports to create markers for
 */
export function createAirportMarkers(app: MapApp, airports: Airport[]): void {
  const map = app.map;
  if (!map) return;

  for (const airport of airports) {
    const name = airport.name;
    const element = createAirportElement(name, airport.code ?? NO_CODE_LABEL);
    // The relief or the far side of the globe hides it, and its code with
    // it: the stylesheet fades it out (`opacityWhenCovered` is its opacity)
    const marker = new Marker({
      element,
      anchor: "center",
      opacityWhenCovered: 0,
    })
      .setLngLat(toLngLat([airport.lat, airport.lon]))
      .addTo(map);

    // The popup is the one AirportManager shares between all airports
    const airportMarker: AirportMarker = {
      marker,
      getLatLng: () => {
        const { lat, lng } = marker.getLngLat();
        return { lat, lng };
      },
      getElement: () => element,
      getControl: () => airportControl(element),
      openPopup: () => app.airportManager.openPopup(name),
      closePopup: () => app.airportManager.closePopup(name),
      isPopupOpen: () => app.airportManager.isPopupOpen(name),
      // `hidden` rather than taking the marker off the map: a hidden
      // element leaves the tab order
      setVisible: (visible) => {
        element.hidden = !visible;
      },
      setHome: (home) => setAirportElementHome(element, home),
    };

    // A button reports Enter and Space as a click, and so does the chip of
    // the code while it is the target (onChipKey), so this one listener is
    // the mouse, the finger and the keyboard, on the dot and on the code
    // alike. A second activation closes the popup again, as the airplane's
    // does. The second click of a double click or a double tap is not one:
    // it would close what the first opened (see createActivationFilter).
    const isActivation = createActivationFilter();
    element.addEventListener("click", (event) => {
      if (isActivation(event)) {
        app.airportManager.activateAirport(
          codeOwnerAt(event, element) ?? name,
          app.touchClock.isTouchClick(event),
        );
      }
    });
    // Escape reaches the popup itself only while focus is inside it. One
    // that closes nothing goes on to the page (isPageEscape), which closes
    // the next thing that is open.
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") onChipKey(event);
      else if (app.airportManager.isPopupOpen(name)) {
        event.preventDefault();
        airportMarker.closePopup();
      }
    });

    // In place of one made before, which goes: a second set over the
    // first stayed on the map for good, with no entry left to take it off
    app.airportMarkers[name]?.marker.remove();
    app.airportMarkers[name] = airportMarker;
  }
}

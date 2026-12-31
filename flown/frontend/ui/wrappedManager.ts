/**
 * Wrapped Manager - Handles year-in-review/wrapped feature
 */
import type { FitBoundsOptions } from "maplibre-gl";
import type { MapApp } from "../mapApp";
import type { Airport, CameraView } from "../types";
import { domCache } from "../utils/domCache";
import { hideControls, restoreControls } from "./wrappedChrome";
import { toLngLat, whenMapComplete } from "../utils/mapHelpers";
import { prefersReducedMotion } from "../utils/motion";
import {
  TOAST_ALERT_ID,
  TOAST_STACK_ID,
  TOAST_STATUS_ID,
} from "../utils/toast";
import { airportCode, findHomeBase } from "../features/airports";
import { countryFlagSrc, groupByCountry } from "../features/countries";
import { countryDisplayName } from "../utils/formatters";
import {
  calculateYearStats,
  findFurthestAirport,
  generateFunFacts,
} from "../features/wrapped";
import type { Coordinate } from "../utils/geometry";
import {
  calculateFilteredStatistics,
  filterStatisticsInSlices,
} from "../calculations/panelStats";
import type { FilteredStatistics } from "../types";
import { datasetIndex, type FilterView } from "../calculations/datasetIndex";
import { knownNewAreaKm2, yearNewAreaKm2 } from "../calculations/newAreas";
import { whenIdle } from "../utils/whenIdle";
import { loadExtras, loadStory } from "../services/featureLoader";
import { reportUnavailable } from "./lazyBundles";
import type { StoryInput } from "../features/story";
import { dismissToast, showToast } from "../utils/toast";
import { logError } from "../utils/logger";
import { STATS_FAILED_HTML } from "./statsManager";
import {
  generateStatsHtml,
  generateFunFactsHtml,
  generateAircraftFleetHtml,
  generateHomeBaseHtml,
  generateDestinationsHtml,
} from "../utils/wrappedHtml";
import { watchScrollEnd, type ScrollEndWatcher } from "../utils/scrollFade";
import { siteData } from "../state/siteData";
import {
  FIT_PADDING,
  followDestinationHover,
  overviewBounds,
  type WrappedOverview,
} from "./wrappedMap";
import { userView } from "./replayState";
import { trustedHtml } from "../utils/trustedHtml";

/** What the map holds that takes focus: markers, and their popups */
const MAP_TAB_STOPS = ".maplibregl-marker, .maplibregl-popup";

/**
 * Elements that stay out of the inert set while the dialog is open: the
 * toasts, whose live regions would otherwise fall silent for as long as
 * Wrapped is open.
 */
const NON_INERT_IDS = new Set([
  TOAST_STACK_ID,
  TOAST_STATUS_ID,
  TOAST_ALERT_ID,
]);

/** An error stays until it is dismissed, or until a later try has worked */
const POSTER_FAILED_MESSAGE = "Could not save the poster. Try again.";
const STORY_UNOPENED_MESSAGE = "Could not open the story. Try again.";

/** Said while a poster takes longer than SAVING_AFTER_MS to save */
const SAVING_MESSAGE = "Saving the poster…";

/**
 * How long a poster takes before that is said (ms). Most are saved within a
 * second, and the message that it is saved would talk over this one.
 */
const SAVING_AFTER_MS = 1000;

/** Delay before the map is remeasured after moving back out of the dialog */
const MAP_RESTORE_DELAY_MS = 100;

/**
 * Longest the map panel holds its placeholder waiting for tiles. The map
 * says when they have landed; this covers the case where it never does:
 * offline, or in a tab that is hidden and renders no frames.
 */
const MAP_REVEAL_TIMEOUT_MS = 1200;

const coordinatesByAirports = new WeakMap<Airport[], Map<string, Coordinate>>();

/**
 * Airport coordinates exported by the backend, keyed by airport name. Kept
 * with the airports array, which is loaded once.
 */
function airportCoordinates(): Map<string, Coordinate> {
  const airports = siteData.airports;
  if (!airports) return new Map();
  let coordinates = coordinatesByAirports.get(airports);
  if (!coordinates) {
    coordinates = new Map();
    for (const airport of airports) {
      if (typeof airport.lat === "number" && typeof airport.lon === "number") {
        coordinates.set(airport.name, [airport.lat, airport.lon]);
      }
    }
    coordinatesByAirports.set(airports, coordinates);
  }
  return coordinates;
}

export class WrappedManager {
  private app: MapApp;
  /**
   * Where the map goes back to on close: its parent, and the element it
   * stood before. An index into the parent's children went stale once the
   * mobile bar came or went ahead of the map across the breakpoint.
   */
  private originalMapParent: HTMLElement | null;
  private originalMapNext: Element | null;
  private savedControlDisplays: Map<HTMLElement, string> = new Map();
  private escapeHandler: ((e: KeyboardEvent) => void) | null = null;
  /** Android's Back closes the dialog (see watchBack in ui/mobileSheet.ts) */
  private backWatcher: CloseWatcher | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private inertElements: Element[] = [];
  private inertObserver: MutationObserver | null = null;
  private mapMoveTimer: ReturnType<typeof setTimeout> | null = null;
  private mapResizeTimer: ReturnType<typeof setTimeout> | null = null;
  private mapRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  /** Drops the map panel's placeholder; held so a close can run it early */
  private revealMap: (() => void) | null = null;
  private cardsScroll: ScrollEndWatcher | null = null;
  /**
   * The map view from before the dialog fitted it to the data. Kept until
   * the close has put it back, so a reopening in between does not take the
   * fitted view for the user's.
   */
  private savedView: CameraView | null = null;
  /**
   * Stops the statistics the cards wait for (see fillCards), null when
   * they wait for none
   */
  private statsAbort: AbortController | null = null;
  private posterAbort: AbortController | null = null;
  /** Closes the story (see openStory), null while none is open */
  private storyAbort: AbortController | null = null;
  /**
   * What the cards were filled from, for the story of the same flights;
   * null while they are being prepared
   */
  private story: StoryInput | null = null;
  private destroyed = false;
  private unsubscribeData: () => void;
  /** Counts the openings, so a late answer knows its own */
  private opened = 0;
  /** Where the dialog fits the map to, while it is open */
  private overview: WrappedOverview | null = null;
  /** The airports of the destinations card, in the order of its rows */
  private destinations: string[] = [];
  /** Takes the listeners of the dialog's own controls off */
  private readonly listening = new AbortController();
  /** Drops a flight to a destination still waiting for the pointer */
  private readonly cancelHover: () => void = () => {};

  /**
   * The user's own map view while the dialog holds the map fitted to all
   * the data, null otherwise. The state manager saves this one: with the
   * fitted view in the URL and in storage, a reload or a shared link landed
   * on the overview once the dialog was closed. The zoom is the map's own;
   * the state manager converts it like any other.
   */
  userMapView(): CameraView | null {
    return this.savedView;
  }

  /**
   * Fill the cards of an open dialog anew: the airports came through the
   * toast's Retry, which names the destinations and the home base
   */
  refresh(): void {
    if (this.app.wrappedVisible) this.fillCards();
  }

  constructor(app: MapApp) {
    this.app = app;
    this.originalMapParent = null;
    this.originalMapNext = null;

    // A year that finishes loading while the dialog is open replaces the
    // cards, which were computed from the data that was there before, and
    // so does a filter that changes without new data (an aircraft held
    // while a year loaded, applied as that load failed). The map follows
    // them to the flights now there.
    this.unsubscribeData = app.store.subscribeKeys(
      ["currentData", "selectedYear", "selectedAircraft"],
      () => {
        if (!app.wrappedVisible) return;
        this.fillCards();
        const overview = this.overview;
        if (!overview) return;
        overview.bounds = overviewBounds(app);
        app.map?.fitBounds(overview.bounds, overview.options);
      },
    );

    const signal = this.listening.signal;
    const poster = domCache.get("wrapped-poster", HTMLButtonElement);
    poster?.addEventListener("click", () => void this.savePoster(poster), {
      signal,
    });
    const story = domCache.get("wrapped-story", HTMLButtonElement);
    story?.addEventListener("click", () => void this.openStory(), { signal });
    // A card on: the next to the top of the column. The first is taller
    // than the column where its figures need it, so a page down could stop
    // short of the next. The focus goes to its heading, which reads out what
    // is there: it stayed on the button, under the dialog's header.
    const more = domCache.get("wrapped-more-btn");
    more?.addEventListener(
      "click",
      () => {
        const column = domCache.get("wrapped-cards-column");
        const next = more.closest("section")?.nextElementSibling;
        if (!column || !next) return;
        const heading = next.querySelector("h2");
        if (heading) heading.tabIndex = -1;
        heading?.focus({ preventScroll: true });
        column.scrollBy({
          top:
            next.getBoundingClientRect().top -
            column.getBoundingClientRect().top,
          behavior: prefersReducedMotion() ? "instant" : "smooth",
        });
      },
      { signal },
    );
    // Hovering a destination flies the map there
    const grid = domCache.get("wrapped-airports-grid");
    if (grid) {
      this.cancelHover = followDestinationHover(
        app,
        grid,
        (row) => {
          const rows = [...grid.querySelectorAll(".destination")];
          const name = this.destinations[rows.indexOf(row)];
          return name ? airportCoordinates().get(name) : undefined;
        },
        () => (app.wrappedVisible ? this.overview : null),
        signal,
      );
    }
  }

  private setWrappedVisible(visible: boolean): void {
    this.app.store.set("wrappedVisible", visible);
  }

  /**
   * Put the cards column back to the top for this opening and keep the
   * bottom fade in step with its scroll position: the fade says "there is
   * more below", so it has to go once there is not. Only the desktop layout
   * scrolls the column; the stacked one scrolls the dialog and drops the
   * mask in CSS.
   */
  private prepareCardsScroll(column: HTMLElement): void {
    // The column keeps its scroll position between openings, so without this
    // reopening Wrapped lands mid-card instead of on the title
    column.scrollTop = 0;
    this.cardsScroll = watchScrollEnd(column);
  }

  /**
   * Hold the placeholder until the map has something to show.
   *
   * Moving the map in takes two frames; its tiles take as long as the
   * network does, and the panel showed a black rectangle for all of it.
   */
  private revealMapWhenPainted(container: HTMLElement): void {
    const map = this.app.map;
    // Taken down early by a close, which aborts the wait with it
    const waiting = new AbortController();
    const reveal = (): void => {
      if (waiting.signal.aborted) return;
      waiting.abort();
      this.revealMap = null;
      container.classList.remove("is-awaiting-map");
    };
    this.revealMap = reveal;
    if (!map) {
      reveal();
      return;
    }
    // The fitted view at rest with its tiles drawn, the first moment the
    // panel has anything to show (whenMapComplete, at every frame; a map
    // already at rest is complete at once). Nor before the heat of the
    // flights is on it: the year worker draws it (see DataManager.drawHeat),
    // and the map is at rest meanwhile, with the heat of what it showed
    // before.
    void whenMapComplete(
      map,
      () => !this.app.dataManager.heatRequests && !map.isMoving(),
      [],
      MAP_REVEAL_TIMEOUT_MS,
      waiting.signal,
    ).then(reveal);
  }

  /**
   * Fit options for the overview, without the animation for reduced motion.
   * No duration: the map's default carries the fit, as it always has. The
   * overview is north up and flat, whatever the user's view was: it is read
   * next to a list of places, and a fit is only exact for a flat map.
   */
  private fitOptions(): FitBoundsOptions {
    return {
      padding: FIT_PADDING,
      bearing: 0,
      pitch: 0,
      animate: !prefersReducedMotion(),
    };
  }

  /** Open the dialog on its cards, with the map fitted to their flights */
  showWrapped(): void {
    if (!this.app.map || this.app.wrappedVisible) return;
    // Replay owns the map while it runs, and so does the hotspot tour; the
    // control is disabled then, and this covers every other way in (the
    // mobile tab, a restored state, a click whose bundle came late)
    if (this.app.replayActive || this.app.tourView) return;

    // A close that is still settling must not remeasure a map that is about
    // to move back into the dialog
    this.cancelPendingMapTimers();
    this.opened++;

    this.fillCards();

    // Move the map into the wrapped container
    const mapContainer = domCache.get("map");
    const wrappedMapContainer = domCache.get("wrapped-map-container");

    if (!mapContainer || !wrappedMapContainer) return;

    // Where the map is now, taken on every opening: the page around it
    // changes between two of them (the mobile bar goes in ahead of the map
    // or out again as the window crosses the breakpoint). A map still in
    // the dialog, from a close whose move has not run, is not where it
    // belongs.
    if (mapContainer.parentElement !== wrappedMapContainer) {
      this.originalMapParent = mapContainer.parentElement;
      this.originalMapNext = mapContainer.nextElementSibling;
    }

    // The dialog fits the map to all the data; closing it puts the user's
    // own view back. A view still waiting to be put back by a close that is
    // settling is the user's, the current one is the fitted one; and while
    // the camera flies back to the user's view from the tour or a chase,
    // that one is (userView)
    const view = this.savedView ? null : userView(this.app);
    if (view) this.savedView = view;
    const overview = (this.overview = {
      bounds: overviewBounds(this.app),
      options: this.fitOptions(),
    });
    this.app.map.fitBounds(overview.bounds, overview.options);

    // The controls go while the dialog has the map (see hideControls)
    this.savedControlDisplays = hideControls();

    // Show modal first to ensure wrapped-map-container has dimensions
    const modal = domCache.get("wrapped-modal");
    if (modal) {
      modal.hidden = false;
      this.trapFocus(modal);
    }
    this.setWrappedVisible(true);

    const cardsColumn = domCache.get("wrapped-cards-column");
    if (cardsColumn) this.prepareCardsScroll(cardsColumn);
    // The stacked layout scrolls the content row instead of the column, and
    // it keeps its position between openings just the same
    const content = domCache.get("wrapped-content");
    if (content) content.scrollTop = 0;

    // Add Escape key handler to close modal; one something else took first
    // is not the dialog's as well
    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        // Nor what the watcher below or one under the dialog would take
        e.preventDefault();
        this.closeWrapped();
      }
    };
    document.addEventListener("keydown", this.escapeHandler);
    if (window.CloseWatcher) {
      this.backWatcher = new window.CloseWatcher();
      this.backWatcher.onclose = () => this.closeWrapped();
    }

    // The map is moved in two frames from now, and its tiles land after
    // that. Until then the panel would be an empty rectangle taking up most
    // of the dialog, so it holds a placeholder of its own surface and the
    // map fades in over it.
    wrappedMapContainer.classList.add("is-awaiting-map");

    // Wait for modal to render and have dimensions. The handles are cleared
    // on close so that a quick close cannot move the map into a hidden dialog.
    this.mapMoveTimer = setTimeout(() => {
      this.mapMoveTimer = null;
      if (!this.app.wrappedVisible) return;
      // Now move map into wrapped container (which now has dimensions)
      wrappedMapContainer.appendChild(mapContainer);

      // Make sure the map container fills the wrapped container
      mapContainer.style.width = "100%";
      mapContainer.style.height = "100%";
      mapContainer.style.borderRadius = "var(--radius-sheet)";
      mapContainer.style.overflow = "hidden";

      // Force a layout recalculation
      wrappedMapContainer.offsetHeight;

      // Now that container has dimensions, have the map measure it
      this.mapResizeTimer = setTimeout(() => {
        this.mapResizeTimer = null;
        if (!this.app.map || !this.app.wrappedVisible) return;
        this.app.map.resize();
        this.app.map.fitBounds(overview.bounds, overview.options);
        this.revealMapWhenPainted(wrappedMapContainer);
      }, 100);
    }, 50);
  }

  /** The selected year and aircraft's view of the data, if there is any */
  private filterView(): FilterView | null {
    const data = this.app.currentData;
    return data
      ? datasetIndex(data).filter(
          this.app.selectedYear,
          this.app.selectedAircraft,
        )
      : null;
  }

  /**
   * Fill the cards for the selected year and aircraft from the loaded data,
   * on opening and again when other data finishes loading while the dialog
   * is open.
   *
   * The cards need the statistics of the filter, which walk every flight it
   * keeps: a third of a second on a phone for all the years, and the page
   * did nothing else meanwhile. They are worked out in slices (see
   * filterStatisticsInSlices), at once for a filter they are kept for or a
   * small one. Until a longer one is in, the dialog is open and says it is
   * preparing the cards: it used to open only then, and a click showed
   * nothing for seconds on a slow device. A close or newer data stops the
   * work.
   */
  private fillCards(): void {
    this.stopCardWork();
    const view = this.filterView();
    const controller = new AbortController();
    const stats = view
      ? filterStatisticsInSlices(view, controller.signal)
      : calculateFilteredStatistics({ pathInfo: [], segments: [] });
    if (!(stats instanceof Promise)) {
      this.renderContent(stats);
      return;
    }
    this.statsAbort = controller;
    this.renderLoading();
    stats.then(
      (filteredStats) => {
        if (controller.signal.aborted || this.destroyed) return;
        this.statsAbort = null;
        this.renderContent(filteredStats);
      },
      (error: unknown) => {
        if (controller.signal.aborted || this.destroyed) return;
        this.statsAbort = null;
        logError(error);
        // Not "Preparing" for as long as the dialog stays open
        domCache.get("wrapped-cards-column")?.removeAttribute("aria-busy");
        const statsEl = domCache.get("wrapped-stats");
        if (statsEl) statsEl.innerHTML = trustedHtml(STATS_FAILED_HTML);
      },
    );
  }

  /**
   * A close or a new filter invalidates the figures and their poster. A
   * story that is open stays as it is until the dialog closes: it is of
   * the flights the cards showed when it was asked for, and data that
   * comes in behind it is no reason to take it away.
   */
  private stopCardWork(closing = false): void {
    this.posterAbort?.abort();
    // The next press need not wait for what this one was waiting for
    this.posterAbort = null;
    if (closing) {
      this.storyAbort?.abort();
      this.storyAbort = null;
    }
    this.statsAbort?.abort();
    this.statsAbort = null;
  }

  /**
   * Title the dialog for the selected year, or for all of them, with the
   * aircraft it is of while one is selected
   */
  private renderTitle(): void {
    // The card is titled by its words alone: a sparkle emoji ignored the
    // heading's gradient, and a drawn star beside the type read as a stray
    const year = this.app.selectedYear;
    const all = year === "all";
    // The visitor is spoken to of their own flights alone: whoever looks at
    // a published site is rarely its pilot
    const title =
      (this.app.config.localFlights ? "Your " : "") +
      (all ? "Flight History" : "Year in Flight");
    // In the words of the year select
    const period = all ? "All years" : year;
    for (const [id, text] of [
      ["wrapped-title", title],
      ["wrapped-year", period],
    ] as const) {
      const el = domCache.get(id);
      if (el) el.textContent = text;
    }
    // The figures are of its flights alone. Emptied too, as the name of the
    // dialog reads it out hidden as well.
    const aircraft = this.app.selectedAircraft;
    const el = domCache.get("wrapped-aircraft");
    if (el) {
      el.hidden = aircraft === "all";
      el.textContent = el.hidden ? "" : aircraft;
    }
  }

  private async savePoster(button: HTMLButtonElement): Promise<void> {
    if (this.posterAbort) return;
    const tapped = Date.now();
    const controller = new AbortController();
    this.posterAbort = controller;
    // Not `disabled`, which let the focus fall out of the dialog
    button.setAttribute("aria-disabled", "true");
    const saving = setTimeout(() => showToast(SAVING_MESSAGE), SAVING_AFTER_MS);
    try {
      const extras = await loadExtras();
      if (controller.signal.aborted) return;
      if (!extras) return reportUnavailable(POSTER_FAILED_MESSAGE);
      dismissToast(POSTER_FAILED_MESSAGE);
      await extras.exportPoster(this.app, tapped, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      logError(error);
      showToast(POSTER_FAILED_MESSAGE, "error");
    } finally {
      clearTimeout(saving);
      // Unless a later press is at it
      if (this.posterAbort === controller) this.posterAbort = null;
      if (!this.posterAbort) {
        dismissToast(SAVING_MESSAGE);
        button.removeAttribute("aria-disabled");
      }
    }
  }

  /**
   * Show the flights of the cards as a story: a few pictures in the format
   * of a phone's stories, to look through and to share (ui/storyViewer.ts).
   * They come with a bundle of their own, fetched on the first press. The
   * button stays as it is meanwhile, for the focus to come back to: one
   * story at a time is what storyAbort holds.
   */
  private async openStory(): Promise<void> {
    const input = this.story;
    if (this.storyAbort || !input) return;
    const controller = new AbortController();
    this.storyAbort = controller;
    try {
      const story = await loadStory();
      if (controller.signal.aborted) return;
      if (!story) return reportUnavailable(STORY_UNOPENED_MESSAGE);
      dismissToast(STORY_UNOPENED_MESSAGE);
      // Named and titled as the poster is (exportPoster of ui/mapExport.ts):
      // by the flights it is of, and not as the page, which names a flight
      // that is still selected under Wrapped
      const aircraft = input.aircraft === "all" ? "" : input.aircraft;
      await story.showStory(input, {
        fileStem:
          "flown_" +
          input.year +
          (aircraft && "_" + aircraft.replace(/[^A-Za-z0-9-]+/g, "-")),
        title:
          (input.year === "all" ? "All years" : input.year) +
          (aircraft && " · " + aircraft) +
          " · " +
          this.app.pathSelection.siteTitle,
        signal: controller.signal,
        flagSrc: countryFlagSrc,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      logError(error);
      showToast(STORY_UNOPENED_MESSAGE, "error");
    } finally {
      if (this.storyAbort === controller) this.storyAbort = null;
    }
  }

  /**
   * Say the cards are being prepared, in the words and the style of the
   * statistics panel's loading line, in place of the figures. The column is
   * busy until renderContent fills it: the cards of the last opening, or of
   * the data before, must not show for the new filter. The cards below the
   * figures are hidden until renderContent says which have anything: they
   * were emptied, and showed as blank tiles meanwhile.
   */
  private renderLoading(): void {
    this.renderTitle();
    this.story = null;
    domCache.get("wrapped-poster")?.setAttribute("hidden", "");
    domCache.get("wrapped-story")?.setAttribute("hidden", "");
    const statsEl = domCache.get("wrapped-stats");
    if (statsEl) {
      const what = this.app.selectedYear === "all" ? "flight history" : "year";
      statsEl.innerHTML = trustedHtml(
        `<p class="stats-loading" role="status">Preparing the ${what}…</p>`,
      );
    }
    for (const card of ["facts", "fleet", "airports"]) {
      domCache.get("wrapped-card-" + card)?.toggleAttribute("hidden", true);
    }
    domCache.get("wrapped-cards-column")?.setAttribute("aria-busy", "true");
    this.cardsScroll?.update();
  }

  /** Fill the cards with the statistics of the selected filter */
  private renderContent(filteredStats: FilteredStatistics): void {
    domCache.get("wrapped-cards-column")?.removeAttribute("aria-busy");
    // Use the currently selected year (including 'all')
    const year = this.app.selectedYear;

    // The filter view of the dataset is shared with the statistics panel,
    // so a filter it already computed is not walked again here
    const view = this.filterView();
    const segments = view?.segments() ?? [];

    const yearStats = calculateYearStats(
      this.app.aircraftModels,
      filteredStats,
    );

    this.renderTitle();

    const statsEl = domCache.get("wrapped-stats");
    if (statsEl) {
      statsEl.innerHTML = trustedHtml(
        generateStatsHtml(yearStats, filteredStats),
      );
    }
    domCache.get("wrapped-poster")?.removeAttribute("hidden");
    // The story is of the same flights, from what the cards are filled with
    const story: StoryInput = {
      year,
      aircraft: this.app.selectedAircraft,
      stats: filteredStats,
      fleet: yearStats.aircraft_list,
      paths: view?.paths ?? [],
      segments,
      airports: new Map(
        (siteData.airports ?? []).map((airport) => [airport.name, airport]),
      ),
      homeBase: findHomeBase(view?.airportCounts() ?? {}),
      newAreaKm2: null,
    };
    this.story = story;
    domCache
      .get("wrapped-story")
      ?.toggleAttribute("hidden", filteredStats.num_paths === 0);

    // Build fun facts section with dynamic, varied facts
    const renderFacts = (newAreaKm2: number | null): void => {
      story.newAreaKm2 = newAreaKm2;
      const funFactsEl = domCache.get("wrapped-fun-facts");
      if (!funFactsEl) return;
      const facts = generateFunFacts(
        yearStats,
        filteredStats,
        year,
        newAreaKm2,
        this.app.selectedAircraft,
      );
      funFactsEl.innerHTML = trustedHtml(generateFunFactsHtml(facts));
      // Without a fact the card would be a heading over a blank tile
      const card = domCache.get("wrapped-card-facts");
      if (card) card.hidden = !facts.length;
    };
    // The airspace new in the year is counted from the earlier years the
    // page holds already (see yearNewAreaKm2), and left out unless it holds
    // them all. Counted the first time, it took 48 ms with a desktop's
    // speed, longer than the statistics the cards are sliced for, so then
    // it is counted once the dialog is open, and its fact added.
    const known = knownNewAreaKm2(segments);
    renderFacts(known ?? null);
    if (known === undefined) {
      const opened = this.opened;
      whenIdle(() => {
        // Still the cards it was counted for
        if (
          opened !== this.opened ||
          !this.app.wrappedVisible ||
          this.statsAbort ||
          this.filterView()?.segments() !== segments
        ) {
          return;
        }
        const area = yearNewAreaKm2(
          year,
          segments,
          siteData.metadata?.available_years ?? [],
          (before) => this.app.dataManager.cachedData(before),
        );
        if (area) renderFacts(area);
      });
    }

    // The sections below are conditional, so clear them first: a year
    // without aircraft or airports must not show the previous year's content
    const fleetEl = domCache.get("wrapped-aircraft-fleet");
    const topAirportsEl = domCache.get("wrapped-top-airports");
    const gridEl = domCache.get("wrapped-airports-grid");
    if (fleetEl) fleetEl.replaceChildren();
    if (topAirportsEl) topAirportsEl.replaceChildren();
    if (gridEl) gridEl.replaceChildren();
    this.destinations = [];

    // Build aircraft fleet section using year-filtered data
    if (yearStats.aircraft_list && yearStats.aircraft_list.length > 0) {
      const fleetHtml = generateAircraftFleetHtml(yearStats);
      if (fleetEl) fleetEl.innerHTML = trustedHtml(fleetHtml);
    }

    // Build home base section using year-filtered airport data
    if (yearStats.airport_names && yearStats.airport_names.length > 0) {
      const airportCounts = view?.airportCounts() ?? {};
      const homeBase = findHomeBase(airportCounts);
      const homeBaseCount = homeBase ? (airportCounts[homeBase] ?? 0) : 0;

      if (homeBase) {
        const homeBaseHtml = generateHomeBaseHtml(
          { name: homeBase, flight_count: homeBaseCount },
          airportCode(homeBase),
        );
        if (topAirportsEl) topAirportsEl.innerHTML = trustedHtml(homeBaseHtml);

        // Every airport is listed, the home base included, so the country
        // groups are complete; home base and furthest airport are accented
        const grouped = groupByCountry(yearStats.airport_names);
        const furthest = findFurthestAirport(
          homeBase,
          yearStats.airport_names,
          airportCoordinates(),
        );

        // The rows of the card, in order, for the hover over them
        this.destinations = [...grouped.values()].flat();
        const destinationsHtml = generateDestinationsHtml(grouped, {
          countryName: countryDisplayName,
          flagSrc: countryFlagSrc,
          airportCode,
          homeBase,
          furthest,
        });
        if (gridEl) {
          gridEl.innerHTML = trustedHtml(destinationsHtml);
          // The groups fade in one after another. Set here rather than in
          // the markup: the CSP allows no style attributes.
          gridEl
            .querySelectorAll<HTMLElement>(".country-group")
            .forEach((group, index) => {
              group.style.animationDelay = index / 10 + "s";
            });
        }
      }
    }

    // A card left empty is hidden: it would be a blank tile, named by a
    // heading that is not there (the facts card is shown by renderFacts)
    const fleetCard = domCache.get("wrapped-card-fleet");
    if (fleetCard) fleetCard.hidden = !fleetEl?.innerHTML;
    const airportsCard = domCache.get("wrapped-card-airports");
    if (airportsCard) {
      airportsCard.hidden = !topAirportsEl?.innerHTML && !gridEl?.innerHTML;
    }

    // The cards were just rewritten, which is neither a scroll nor a
    // resize: without this the fade at the bottom of the column keeps
    // whatever verdict the previous set of cards left behind
    this.cardsScroll?.update();
  }

  /**
   * Keep keyboard and screen reader focus inside the dialog: remember the
   * opener, make everything outside the dialog inert and focus the close
   * button. The map's <main> goes inert with the rest of the page, which
   * leaves the map alone: it is moved out of it into the dialog.
   *
   * A snapshot of the children is not enough. Crossing the breakpoint while
   * the dialog is open mounts the mobile bar onto the body, and without the
   * observer its five tabs joined the dialog's tab cycle and stayed operable,
   * so a keyboard user could open a sheet behind the modal.
   *
   * The map comes along, and with it the airport markers, which are
   * tabbable: dozens of stops that open popups over the overview. They are
   * taken out of the tab cycle until the dialog closes, one by one. The
   * container they sit in is the element MapLibre listens on for every
   * drag, pinch and wheel, so making that one inert would freeze the
   * overview map, which is there to be panned and zoomed. The airports are
   * created at start-up, or late by the Retry of their failed load, whose
   * toast stays above the dialog: those that come while it is open are made
   * inert as they come. Replay's airplane cannot exist while Wrapped is
   * open (neither starts while the other runs). Popups are closed, the
   * values a hover or a tap left on a flight included, and whatever should
   * be left of them is made inert as well.
   *
   * A container that still takes gestures also still reports clicks and
   * pointer moves. Those select flights and show their values on the main
   * map, which the overview is not: MapApp's click dispatcher and
   * LayerManager's hover stand down while `wrappedVisible` is set.
   */
  private trapFocus(modal: HTMLElement): void {
    const active = document.activeElement;
    // Opened from a link or a restored state, focus is on the body
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body ? active : null;

    const makeInert = (el: Element): void => {
      if (
        el === modal ||
        NON_INERT_IDS.has(el.id) ||
        el.hasAttribute("inert")
      ) {
        return;
      }
      el.setAttribute("inert", "");
      this.inertElements.push(el);
    };

    this.inertElements = [];
    Array.from(document.body.children).forEach(makeInert);
    for (const marker of Object.values(this.app.airportMarkers)) {
      if (marker.isPopupOpen()) marker.closePopup();
    }
    this.app.layerManager.closeSegmentPopup();
    document.querySelectorAll(`#map :is(${MAP_TAB_STOPS})`).forEach(makeInert);

    this.inertObserver = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (record.target === document.body || node.matches(MAP_TAB_STOPS))
          ) {
            makeInert(node);
          }
        }
      }
    });
    // And on the map, the markers of airports that come late, from the
    // Retry of their failed load whose toast stays above the dialog, and
    // their popups
    const map = this.app.map;
    for (const parent of [
      document.body,
      map?.getContainer(),
      map?.getCanvasContainer(),
    ]) {
      if (parent) this.inertObserver.observe(parent, { childList: true });
    }

    const first = modal.querySelector(".close-btn");
    if (first instanceof HTMLElement) first.focus();
  }

  private releaseFocus(): void {
    this.inertObserver?.disconnect();
    this.inertObserver = null;
    this.inertElements.forEach((el) => el.removeAttribute("inert"));
    this.inertElements = [];

    const opener = this.previouslyFocused;
    this.previouslyFocused = null;
    if (opener && document.contains(opener)) {
      // A hidden opener (for example while the controls are collapsed) stays
      // in the document but cannot take focus
      opener.focus();
      if (document.activeElement === opener) return;
    }

    // No opener to return to: the control that opens the dialog is where
    // it would have been opened from, on either layout
    for (const id of ["wrapped-btn", "mobile-tab-wrapped"]) {
      const control = document.getElementById(id);
      control?.focus();
      if (control && document.activeElement === control) return;
    }
  }

  /** Cancel the deferred map move, resize and restore timers */
  private cancelPendingMapTimers(): void {
    if (this.mapMoveTimer !== null) {
      clearTimeout(this.mapMoveTimer);
      this.mapMoveTimer = null;
    }
    if (this.mapResizeTimer !== null) {
      clearTimeout(this.mapResizeTimer);
      this.mapResizeTimer = null;
    }
    if (this.mapRestoreTimer !== null) {
      clearTimeout(this.mapRestoreTimer);
      this.mapRestoreTimer = null;
    }
    // Takes the placeholder down and ends its wait for the map
    // (whenMapComplete) with it
    this.revealMap?.();
  }

  /** Drop every pending timer and listener; the dialog stays as it is */
  destroy(): void {
    this.destroyed = true;
    this.listening.abort();
    this.cancelHover();
    this.stopCardWork(true);
    this.unsubscribeData();
    this.cancelPendingMapTimers();
    this.cardsScroll?.stop();
    this.cardsScroll = null;
    if (this.escapeHandler) {
      document.removeEventListener("keydown", this.escapeHandler);
      this.escapeHandler = null;
    }
    this.backWatcher?.destroy();
    this.inertObserver?.disconnect();
    this.inertObserver = null;
  }

  closeWrapped(): void {
    this.cancelHover();
    this.overview = null;
    // Cards nobody will see are not worked out any further
    this.stopCardWork(true);
    this.cancelPendingMapTimers();
    this.cardsScroll?.stop();
    this.cardsScroll = null;
    // Move map back to original position
    const mapContainer = domCache.get("map");
    if (!mapContainer) return;

    if (this.originalMapParent) {
      // Before the element that followed it, or at the end should that one
      // have left the page since
      const next =
        this.originalMapNext?.parentElement === this.originalMapParent
          ? this.originalMapNext
          : null;
      this.originalMapParent.insertBefore(mapContainer, next);

      // Restore map styling
      mapContainer.style.width = "";
      mapContainer.style.height = "";
      mapContainer.style.borderRadius = "";
      mapContainer.style.overflow = "";

      // Restore controls to their pre-wrapped display states
      restoreControls(this.savedControlDisplays);
      this.savedControlDisplays.clear();

      // Force map to recalculate size once it is back in the page layout,
      // then put the user's view back. The move this fires is what saves
      // the view to the URL again.
      this.mapRestoreTimer = setTimeout(() => {
        this.mapRestoreTimer = null;
        const view = this.savedView;
        this.savedView = null;
        if (!this.app.map) return;
        this.app.map.resize();
        if (view) {
          this.app.map.jumpTo({
            center: toLngLat([view.center.lat, view.center.lng]),
            zoom: view.zoom,
            bearing: view.bearing,
            pitch: view.pitch,
          });
        }
      }, MAP_RESTORE_DELAY_MS);
    }

    // Focus leaves the dialog while it is still shown, as a hidden element
    // cannot be blurred, and goes back only once it is gone: the mobile bar
    // is hidden under the dialog (wrapped.css), and its Wrapped tab cannot
    // take focus until then
    const modal = domCache.get("wrapped-modal");
    const active = document.activeElement;
    if (active instanceof HTMLElement && modal?.contains(active)) active.blur();
    if (modal) modal.hidden = true;
    this.setWrappedVisible(false);
    this.releaseFocus();

    // Remove Escape key handler, and Back's
    if (this.escapeHandler) {
      document.removeEventListener("keydown", this.escapeHandler);
      this.escapeHandler = null;
    }
    this.backWatcher?.destroy();
  }
}

/**
 * MapApp.initialize: data loading, year selection and restored state.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { createDefaultState } from "../../../../flown/frontend/state/store";
import {
  MAP_STALL_MESSAGE,
  MAP_STALL_MS,
  MapApp,
} from "../../../../flown/frontend/mapApp";
import {
  RESET_VIEW_DONE_MESSAGE,
  startViewPadding,
} from "../../../../flown/frontend/ui/startView";
import { resetSafeArea } from "../../../../flown/frontend/utils/safeArea";
import { measureSafeArea, expectGestureEndedBefore } from "../../testHelpers";
import {
  LngLat,
  Marker as MockMarker,
  resetMapLibreMock,
  type Map as MockMap,
} from "../../../mocks/maplibre-gl";
import {
  loadExtras,
  loadFeatures,
  loadPhone,
  loadWrapped,
} from "../../../../flown/frontend/services/featureLoader";
import {
  featurePart,
  MOBILE_BAR_UNAVAILABLE_MESSAGE,
} from "../../../../flown/frontend/ui/lazyBundles";
import {
  INPUT_EVENTS,
  PICK_INTENT_MS,
} from "../../../../flown/frontend/utils/constants";
import * as toast from "../../../../flown/frontend/utils/toast";

// The instances the mocked manager constructors hand out live in the setup
// module, which is loaded before the mocks are registered
const m = await vi.hoisted(() => import("./mapAppTestSetup"));

vi.mock("../../../../flown/frontend/utils/logger", () => m.modules.logger());
vi.mock("../../../../flown/frontend/utils/domCache", () =>
  m.modules.domCache(),
);
vi.mock("../../../../flown/frontend/utils/toast", () => m.modules.toast());
vi.mock("../../../../flown/frontend/ui/mobileBar", () => m.modules.mobileBar());
vi.mock("../../../../flown/frontend/ui/dataManager", () =>
  m.modules.dataManager(),
);
vi.mock("../../../../flown/frontend/ui/filterManager", () =>
  m.modules.filterManager(),
);
vi.mock("../../../../flown/frontend/ui/airportManager", () =>
  m.modules.airportManager(),
);
vi.mock("../../../../flown/frontend/ui/replayManager", () =>
  m.modules.replayManager(),
);
vi.mock("../../../../flown/frontend/ui/layerManager", () =>
  m.modules.layerManager(),
);
vi.mock("../../../../flown/frontend/ui/stateManager", () =>
  m.modules.stateManager(),
);
vi.mock("../../../../flown/frontend/ui/wrappedManager", () =>
  m.modules.wrappedManager(),
);
vi.mock("../../../../flown/frontend/services/featureLoader", () =>
  m.modules.featureLoader(),
);
vi.mock("../../../../flown/frontend/ui/uiToggles", () => m.modules.uiToggles());
vi.mock("../../../../flown/frontend/ui/pathSelection", () =>
  m.modules.pathSelection(),
);
/** What the start view keeps off the edges with no panels over them */
const START_PADDING = { top: 48, right: 48, bottom: 48, left: 48 };

const toastMock = vi.mocked(toast);

const {
  createApp,
  defaultAirports,
  defaultData,
  defaultMetadata,
  initializeApp,
  mockAirportManagerInstance,
  mockDataManagerInstance,
  mockFilterManagerInstance,
  mockLayerManagerInstance,
  mockMap,
  mockPathSelectionInstance,
  mockReplayManagerInstance,
  mockStateManagerInstance,
  mockStatsManagerInstance,
  mockWrappedManagerInstance,
  resetManagerMocks,
  setupDOM,
  yearSelect,
} = m;

function visibility(app: MapApp, id: string): unknown {
  return mockMap(app).layer(id).layout["visibility"];
}

describe("MapApp.initialize", () => {
  let app: MapApp;

  beforeEach(() => {
    resetManagerMocks();
    m.mobileBar.mountFor.mockReturnValue(null);
    setupDOM();
    app = createApp(MapApp);
  });

  afterEach(() => {
    app.destroy();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetMapLibreMock();
  });

  describe("a map that does not draw", () => {
    it("says so once the map has not gone idle in time", async () => {
      vi.useFakeTimers();
      await initializeApp(app);
      // The worker never answered: the sources are not loaded
      mockMap(app).loaded.mockReturnValue(false);

      vi.advanceTimersByTime(MAP_STALL_MS - 1);
      expect(toastMock.showToast).not.toHaveBeenCalledWith(
        MAP_STALL_MESSAGE,
        "error",
        toast.RELOAD_ACTION,
      );
      vi.advanceTimersByTime(1);
      expect(toastMock.showToast).toHaveBeenCalledWith(
        MAP_STALL_MESSAGE,
        "error",
        toast.RELOAD_ACTION,
      );
    });

    it("takes the notice away once the map has drawn after all", async () => {
      vi.useFakeTimers();
      await initializeApp(app);
      mockMap(app).loaded.mockReturnValue(false);
      vi.advanceTimersByTime(MAP_STALL_MS);
      toastMock.dismissToast.mockClear();

      // An error stays until dismissed, and this one is no longer true
      mockMap(app).emit("idle");

      expect(toastMock.dismissToast).toHaveBeenCalledWith(MAP_STALL_MESSAGE);
    });

    it("says nothing once the map has drawn", async () => {
      vi.useFakeTimers();
      await initializeApp(app);
      mockMap(app).loaded.mockReturnValue(false);
      mockMap(app).emit("idle");

      vi.advanceTimersByTime(MAP_STALL_MS);
      expect(toastMock.showToast).not.toHaveBeenCalledWith(
        MAP_STALL_MESSAGE,
        "error",
        toast.RELOAD_ACTION,
      );
    });

    it("says nothing for a map that has all it needs, or is gone", async () => {
      vi.useFakeTimers();
      await initializeApp(app);
      // No idle since the data came, but nothing is missing either
      vi.advanceTimersByTime(MAP_STALL_MS);

      const other = createApp(MapApp);
      await initializeApp(other);
      mockMap(other).loaded.mockReturnValue(false);
      other.destroy();
      vi.advanceTimersByTime(MAP_STALL_MS);

      expect(toastMock.showToast).not.toHaveBeenCalledWith(
        MAP_STALL_MESSAGE,
        "error",
        toast.RELOAD_ACTION,
      );
    });
  });

  describe("the intro of a link to shared flights", () => {
    const original = window.location.pathname + window.location.search;
    afterEach(() => {
      window.history.replaceState(null, "", original);
      m.playShareIntro.mockClear();
      vi.restoreAllMocks();
    });

    /**
     * The signals of the listeners for input the app puts on the window
     * before the intro, from here on: aborted, they are removed
     */
    function inputListeners(): () => (AbortSignal | undefined)[] {
      const add = vi.spyOn(window, "addEventListener");
      return () =>
        add.mock.calls
          .filter(
            ([type, , options]) =>
              (INPUT_EVENTS as readonly string[]).includes(type) &&
              typeof options === "object" &&
              options.capture === true,
          )
          .map(([, , options]) => (options as AddEventListenerOptions).signal);
    }

    it("plays once the flights are in, the mark taken off the link at once", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");

      let restoredFrom = "";
      mockStateManagerInstance.loadState.mockImplementation(() => {
        restoredFrom = window.location.search;
        return null;
      });

      const listeners = inputListeners();
      await initializeApp(app);

      // Before the state is read, let alone saved 300 ms on
      expect(restoredFrom).toBe("?y=2025&p=a5&sv=4");
      expect(window.location.search).toBe("?y=2025&p=a5&sv=4");
      await vi.waitFor(() =>
        expect(m.playShareIntro).toHaveBeenCalledWith(app),
      );
      // Listened for input until it started, and no longer
      expect(listeners()).toHaveLength(INPUT_EVENTS.length);
      expect(listeners().every((signal) => signal?.aborted)).toBe(true);
    });

    it("does not play once the visitor moved the view before the bundle came", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      // A wheel over the map as the page opens, the data and the bundle
      // still on their way
      mockStateManagerInstance.loadState.mockImplementation(() => {
        window.dispatchEvent(new WheelEvent("wheel"));
        return null;
      });

      const listeners = inputListeners();
      await initializeApp(app);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(m.playShareIntro).not.toHaveBeenCalled();
      expect(listeners()).toHaveLength(INPUT_EVENTS.length);
      expect(listeners().every((signal) => signal?.aborted)).toBe(true);
    });

    it("plays after Tab or a modifier on its own, which move no view", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      // Alt or Cmd and Tab from the app the link came in to
      mockStateManagerInstance.loadState.mockImplementation(() => {
        for (const key of ["Tab", "Alt", "Meta", "Shift", "Control"]) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key }));
        }
        return null;
      });

      await initializeApp(app);

      await vi.waitFor(() =>
        expect(m.playShareIntro).toHaveBeenCalledWith(app),
      );
    });

    it("does not play after Escape, which the visitor pressed to have none", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      mockStateManagerInstance.loadState.mockImplementation(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        return null;
      });

      await initializeApp(app);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(m.playShareIntro).not.toHaveBeenCalled();
    });

    it("keeps the sender's flights out of what the visitor's next visit opens on, and the statistics closed", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedYear: "2025",
        selectedPathIds: [365],
        isolateSelection: true,
        statsPanelVisible: true,
      });

      await initializeApp(app);

      expect(mockStateManagerInstance.visiting).toBe(true);
      // The sheet of a phone would hide the map the intro plays on
      expect(app.statsPanelVisible).toBe(false);
      expect(app.savedState).not.toHaveProperty("statsPanelVisible");
    });

    it("does not fetch it over a load that failed, the mark gone all the same", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      vi.mocked(loadFeatures).mockClear();

      const listeners = inputListeners();
      await initializeApp(app, undefined, undefined, null);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(window.location.search).toBe("?y=2025&p=a5&sv=4");
      expect(m.playShareIntro).not.toHaveBeenCalled();
      expect(loadFeatures).not.toHaveBeenCalled();
      // Nor does it listen for input any longer
      expect(listeners().every((signal) => signal?.aborted)).toBe(true);
    });

    it("does not play from a link without the mark", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4");
      mockStateManagerInstance.visiting = false;

      const listeners = inputListeners();
      await initializeApp(app);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(m.playShareIntro).not.toHaveBeenCalled();
      // Nor listens for input on its account
      expect(listeners()).toHaveLength(0);
      // The flights of a link of the visitor's own are theirs to keep
      expect(mockStateManagerInstance.visiting).toBe(false);
    });
  });

  describe("the flights of a link without a view", () => {
    const frameLinked = m.mockPathSelectionInstance.frameLinked;
    beforeEach(() => {
      frameLinked.mockClear();
      mockStateManagerInstance.linked = true;
    });

    it("are framed once the data is in", async () => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      await initializeApp(app);
      expect(frameLinked).toHaveBeenCalledOnce();
    });

    it.each([
      ["the link has a centre", { center: { lat: 50, lng: 8 } }],
      ["it has the line of a cross-section", { crossSectionLine: "50,8,51,9" }],
    ])("are not where %s", async (_, state) => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
        ...state,
      });
      await initializeApp(app);
      expect(frameLinked).not.toHaveBeenCalled();
    });

    it("are not where the last visit left them on the start view (regression)", async () => {
      // Its state has no centre either (StateManager.forNextVisit), and the
      // next visit was flown away from the view it had left
      mockStateManagerInstance.linked = false;
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      await initializeApp(app);
      expect(app.selectedPathIds).toEqual(new Set([365]));
      expect(frameLinked).not.toHaveBeenCalled();
    });

    it("are not over a load that failed, but once a later one brings them", async () => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      await initializeApp(app, undefined, undefined, null);
      expect(frameLinked).not.toHaveBeenCalled();

      // Retry, or the browser coming back online
      app.currentData = m.defaultData;
      expect(frameLinked).toHaveBeenCalledOnce();
    });

    it("lose the line of a cross-section with a load that failed, before a change is the visitor's", async () => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        crossSectionLine: "50,8,51,9",
      });
      // Which StateManager.unread goes by
      const initializing: boolean[] = [];
      app.store.subscribe("crossSectionLine", (line) => {
        if (!line) initializing.push(app.isInitializing);
      });

      await initializeApp(app, undefined, undefined, null);

      expect(app.crossSectionLine).toBe("");
      expect(initializing).toEqual([true]);
    });

    it("are not framed by a link that plays its intro, which shows them", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      await initializeApp(app);
      expect(frameLinked).not.toHaveBeenCalled();
    });

    it.each<[string, () => void]>([
      [
        "its code does not come",
        () => vi.mocked(loadFeatures).mockResolvedValue(null),
      ],
      ["it does not play", () => m.playShareIntro.mockReturnValueOnce(false)],
    ])(
      "are framed by a link with an intro where %s (regression)",
      async (_, given) => {
        window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
        mockStateManagerInstance.loadState.mockReturnValueOnce({
          selectedPathIds: [365],
        });
        const load = vi.mocked(loadFeatures).getMockImplementation()!;
        given();
        try {
          await initializeApp(app);
          await vi.waitFor(() => expect(frameLinked).toHaveBeenCalledOnce());
        } finally {
          vi.mocked(loadFeatures).mockImplementation(load);
        }
      },
    );

    it("are framed by a link with an intro once a load after a failed one brings them (regression)", async () => {
      window.history.replaceState(null, "", "/?y=2025&p=a5&sv=4&i=1");
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      await initializeApp(app, undefined, undefined, null);
      expect(frameLinked).not.toHaveBeenCalled();

      app.currentData = m.defaultData;
      expect(frameLinked).toHaveBeenCalledOnce();
    });

    it("are not over a map the visitor moved while the data loaded", async () => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedPathIds: [365],
      });
      m.mockDataManagerInstance.loadMetadata.mockImplementationOnce(() => {
        app.map!.jumpTo({ center: [1, 2] });
        return Promise.resolve(null);
      });
      await initializeApp(app);
      expect(frameLinked).not.toHaveBeenCalled();
    });
  });

  describe("data loading", () => {
    it("loads airports, metadata and the selected year's data in order", async () => {
      await initializeApp(app);

      expect(mockDataManagerInstance.loadAirports).toHaveBeenCalledTimes(1);
      expect(mockDataManagerInstance.loadMetadata).toHaveBeenCalledTimes(1);
      expect(mockDataManagerInstance.loadData).toHaveBeenCalledWith("2025");
      expect(app.aircraftModels).toBe(defaultMetadata.aircraft_models);
      expect(app.hasTimingData).toBe(true);
      expect(app.currentData).toBe(defaultData);
      expect(app.fullPathInfo).toBe(defaultData.path_info);
      expect(app.fullPathSegments).toBe(defaultData.path_segments);
      expect(app.isInitializing).toBe(false);
    });

    it("loads the year the page ships with while the map loads its style", async () => {
      yearSelect().add(new Option("2025", "2025", true, true));
      await initializeApp(app);

      expect(
        mockDataManagerInstance.preloadYear,
      ).toHaveBeenCalledExactlyOnceWith("2025");
    });

    it("loads no year ahead that the link or the last visit picked instead", async () => {
      yearSelect().add(new Option("2025", "2025", true, true));
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2019",
      });
      await initializeApp(app);

      expect(mockDataManagerInstance.preloadYear).not.toHaveBeenCalled();
    });

    it("loads no year of the site ahead over the visitor's own flights", async () => {
      yearSelect().add(new Option("2025", "2025", true, true));
      app.config.dataSource = {};
      await initializeApp(app);

      expect(mockDataManagerInstance.preloadYear).not.toHaveBeenCalled();
    });

    it("leaves persistence to the store subscription and the map events", async () => {
      await initializeApp(app);

      // No direct save: the state manager subscribes to the store and the
      // map's moveend, so an extra call here would only be a second write
      expect(mockStateManagerInstance.saveMapState).not.toHaveBeenCalled();
    });

    it("keeps currentData null and continues when data fails to load", async () => {
      await initializeApp(app, defaultAirports, defaultMetadata, null);

      expect(app.currentData).toBeNull();
      expect(app.isInitializing).toBe(false);
    });

    it("publishes the dataset with its aircraft list, in one update", async () => {
      // The layers follow the store: they are drawn once, for the final
      // combination of dataset and aircraft filter
      const seen: unknown[] = [];
      mockFilterManagerInstance.updateAircraftDropdown.mockImplementation(() =>
        seen.push(app.currentData),
      );
      const listener = vi.fn();
      app.store.subscribeKeys(["currentData", "selectedAircraft"], listener);

      await initializeApp(app);

      expect(seen).toEqual([defaultData]);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(
        mockAirportManagerInstance.updateAirportMarkerSizes,
      ).toHaveBeenCalled();
    });

    it("publishes the dataset through the store, where the managers listen", async () => {
      const fn = vi.fn();
      app.store.subscribe("currentData", fn);

      await initializeApp(app);

      expect(fn).toHaveBeenCalledWith(defaultData, null);
    });

    it("creates airport markers", async () => {
      await initializeApp(app);

      expect(Object.keys(app.airportMarkers)).toEqual([
        "Frankfurt EDDF",
        "Munich EDDM",
      ]);
      const markers = Object.values(app.airportMarkers).map(
        (entry) => entry.marker as unknown as MockMarker,
      );
      expect(markers).toHaveLength(2);
      for (const marker of markers) {
        expect(marker).toBeInstanceOf(MockMarker);
        expect(marker.addTo).toHaveBeenCalledWith(app.map);
      }
    });

    it("sets nothing up once the app is destroyed during the first load", async () => {
      let release!: (metadata: typeof defaultMetadata) => void;
      mockDataManagerInstance.loadMetadata.mockReturnValueOnce(
        new Promise((resolve) => (release = resolve)),
      );
      const started = initializeApp(app);
      await vi.waitFor(() =>
        expect(mockDataManagerInstance.loadMetadata).toHaveBeenCalled(),
      );
      const map = mockMap(app);
      app.destroy();
      const counts = ["moveend", "zoomend", "click"].map((type) =>
        map.listenerCount(type),
      );

      release(defaultMetadata);
      await started;

      // No handler came back that a later move would save the view through
      expect(
        ["moveend", "zoomend", "click"].map((type) => map.listenerCount(type)),
      ).toEqual(counts);
      expect(app.isInitializing).toBe(true);
    });

    it("takes a move by hand for the visitor's own view, not one of the app's", async () => {
      await initializeApp(app);
      mockStateManagerInstance.unread = true;

      mockMap(app).emit("movestart");
      mockMap(app).emit("resize");
      mockMap(app).emit("moveend");
      expect(mockStateManagerInstance.unread).toBe(true);

      // Nor one of the overview in Wrapped
      const byHand = { originalEvent: new Event("mousemove") };
      app.wrappedVisible = true;
      mockMap(app).emit("movestart", byHand);
      expect(mockStateManagerInstance.unread).toBe(true);

      app.wrappedVisible = false;
      mockMap(app).emit("movestart", byHand);
      expect(mockStateManagerInstance.unread).toBe(false);

      // A single notch of the wheel, whose move starts without the event
      mockStateManagerInstance.unread = true;
      mockMap(app).emit("wheel", {
        originalEvent: new WheelEvent("wheel", { deltaY: -120 }),
      });
      expect(mockStateManagerInstance.unread).toBe(false);
    });

    it("saves a move by hand on a copied link while the flights load, and only that", async () => {
      const load = async (meanwhile: () => void): Promise<void> => {
        let release!: (metadata: typeof defaultMetadata) => void;
        mockDataManagerInstance.loadMetadata.mockReturnValueOnce(
          new Promise((resolve) => (release = resolve)),
        );
        mockStateManagerInstance.unread = true;
        const started = initializeApp(app);
        await vi.waitFor(() =>
          expect(mockDataManagerInstance.loadMetadata).toHaveBeenCalled(),
        );
        meanwhile();
        mockStateManagerInstance.scheduleSave.mockClear();
        release(defaultMetadata);
        await started;
      };
      await load(() => mockMap(app).emit("movestart"));
      expect(mockStateManagerInstance.unread).toBe(true);
      expect(mockStateManagerInstance.scheduleSave).not.toHaveBeenCalled();
      app.destroy();

      app = createApp(MapApp);
      await load(() =>
        mockMap(app).emit("movestart", { originalEvent: new Event("drag") }),
      );
      expect(mockStateManagerInstance.unread).toBe(false);
      expect(mockStateManagerInstance.scheduleSave).toHaveBeenCalledOnce();
    });

    it("handles null metadata gracefully", async () => {
      await initializeApp(app, defaultAirports, null);

      expect(yearSelect().options).toHaveLength(1);
      expect(app.aircraftModels).toEqual({});
      expect(app.hasTimingData).toBe(false);
      expect(app.selectedYear).toBe("all");
      expect(mockDataManagerInstance.loadData).toHaveBeenCalledWith("all");
    });
  });

  describe("without a data index", () => {
    it("keeps the year of the last visit, says so and keeps the dropdown in step", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2024",
      });

      await initializeApp(app, defaultAirports, null);

      expect(app.selectedYear).toBe("2024");
      expect(yearSelect().value).toBe("2024");
      await vi.waitFor(() =>
        expect(toastMock.showToast).toHaveBeenCalledWith(
          "The list of years is unavailable",
          "error",
          expect.objectContaining({ label: "Retry" }),
        ),
      );
      expect(mockDataManagerInstance.loadData).toHaveBeenCalledWith("2024");
    });
  });

  describe("year selection", () => {
    it("populates the year dropdown and defaults to the latest year", async () => {
      await initializeApp(app);

      expect([...yearSelect().options].map((o) => o.value)).toEqual([
        "all",
        "2024",
        "2025",
      ]);
      expect(yearSelect().options[2]!.textContent).toBe("2025");
      expect(app.selectedYear).toBe("2025");
      expect(yearSelect().value).toBe("2025");
      expect(toastMock.showToast).not.toHaveBeenCalled();
    });

    it("keeps a restored year and syncs the dropdown", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2024",
      });

      await initializeApp(app);

      expect(app.selectedYear).toBe("2024");
      expect(yearSelect().value).toBe("2024");
      expect(app.restoredYearFromState).toBe(true);
    });

    it("does not show the text of a link that is no year in the dropdown", async () => {
      let shown: string | undefined;
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedYear: "Your account is locked",
      });
      m.mockDataManagerInstance.loadMetadata.mockImplementationOnce(() => {
        shown = yearSelect().selectedOptions[0]!.text;
        return Promise.resolve(defaultMetadata);
      });
      await initializeApp(app);
      expect(shown).toBe("Year");
      expect(yearSelect().value).toBe("2025");
    });

    it("names a restored year in the dropdown before the list of years is in", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2024",
      });
      let shown: string[] = [];
      mockDataManagerInstance.loadMetadata.mockImplementation(() => {
        shown = [yearSelect().value, yearSelect().selectedOptions[0]!.text];
        return Promise.resolve(null);
      });
      mockDataManagerInstance.loadAirports.mockResolvedValue(defaultAirports);

      await app.initialize();

      // It said "All years" until the metadata was in, then the year
      expect(shown).toEqual(["2024", "2024"]);
    });

    it('keeps "all" when it was restored from state', async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "all",
      });

      await initializeApp(app);

      expect(app.selectedYear).toBe("all");
      expect(yearSelect().value).toBe("all");
    });

    it("falls back to the latest year with a toast when the restored year is unavailable", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2019",
      });

      await initializeApp(app);

      expect(app.selectedYear).toBe("2025");
      expect(yearSelect().value).toBe("2025");
      expect(toastMock.showToast).toHaveBeenCalledWith(
        "Year 2019 is not available, showing 2025",
        "info",
      );
      expect(mockDataManagerInstance.loadData).toHaveBeenCalledWith("2025");
    });

    it('falls back to "all" when no years are available', async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedYear: "2019",
      });

      await initializeApp(app, defaultAirports, {
        ...defaultMetadata,
        available_years: [],
      });

      expect(app.selectedYear).toBe("all");
      expect(yearSelect().value).toBe("all");
      expect(toastMock.showToast).toHaveBeenCalledWith(
        "Year 2019 is not available, showing all years",
        "info",
      );
    });

    it("applies a year change made through the select during initialization", async () => {
      mockAirportManagerInstance.updateAirportMarkerSizes.mockImplementation(
        () => {
          // user picks another year while data is loading
          yearSelect().value = "2024";
        },
      );

      await initializeApp(app);

      expect(mockFilterManagerInstance.filterByYear).toHaveBeenCalledTimes(1);
      expect(mockFilterManagerInstance.filterByAircraft).not.toHaveBeenCalled();
    });

    it("keeps the aircraft of a link over a failed first load", async () => {
      mockStateManagerInstance.loadState.mockReturnValueOnce({
        selectedYear: "2025",
        selectedAircraft: "D-ABCD",
      });
      await initializeApp(app, undefined, undefined, null);

      expect(app.currentData).toBeNull();
      expect(mockFilterManagerInstance.filterByAircraft).not.toHaveBeenCalled();
      expect(app.selectedAircraft).toBe("D-ABCD");
    });

    it("applies an aircraft change made through the select during initialization", async () => {
      const aircraftSelect = document.getElementById(
        "aircraft-select",
      ) as HTMLSelectElement;
      const option = document.createElement("option");
      option.value = "D-ABCD";
      aircraftSelect.appendChild(option);
      mockAirportManagerInstance.updateAirportMarkerSizes.mockImplementation(
        () => {
          aircraftSelect.value = "D-ABCD";
        },
      );

      await initializeApp(app);

      expect(mockFilterManagerInstance.filterByAircraft).toHaveBeenCalledTimes(
        1,
      );
      expect(mockFilterManagerInstance.filterByYear).not.toHaveBeenCalled();
    });
  });

  describe("resetView", () => {
    /**
     * The year switch as FilterManager does it, reduced to what resetView
     * relies on: the year and whatever `also` sets land in one batch. It
     * keeps the selected flights the year shows, so the selection is
     * `also`'s to clear.
     */
    function switchYearsInOneBatch(): void {
      mockFilterManagerInstance.filterByYear.mockImplementation(
        (year: string, also?: () => void) => {
          app.store.batch(() => {
            app.selectedYear = year;
            also?.();
          });
          return Promise.resolve(true);
        },
      );
    }

    /** Everything a visitor can change, changed */
    function changeEverything(): void {
      app.store.batch(() => {
        app.selectedYear = "2024";
        app.selectedAircraft = "D-ABCD";
        app.selectedPathIds = new Set([...app.selectedPathIds, 1]);
        app.isolateSelection = true;
        app.heatmapVisible = false;
        app.altitudeVisible = true;
        app.airspeedVisible = true;
        app.airportsVisible = false;
        app.aviationVisible = true;
        app.globeVisible = true;
        app.threeDVisible = true;
        app.satelliteVisible = true;
        app.store.set("statsPanelVisible", true);
      });
      mockMap(app).jumpTo({ bearing: 40, pitch: 60 });
    }

    it("goes back to the newest year and every default, in one update", async () => {
      await initializeApp(app);
      switchYearsInOneBatch();
      changeEverything();
      // As PathSelection clears it
      mockPathSelectionInstance.clearSelection.mockImplementationOnce(() => {
        app.selectedPathIds = new Set();
      });
      const defaults = createDefaultState();
      const keys = [
        "selectedAircraft",
        "isolateSelection",
        "heatmapVisible",
        "altitudeVisible",
        "airspeedVisible",
        "airportsVisible",
        "aviationVisible",
        "globeVisible",
        "threeDVisible",
        "satelliteVisible",
        "statsPanelVisible",
      ] as const;
      const listener = vi.fn();
      app.store.subscribeKeys([...keys, "selectedYear"], listener);

      await app.resetView();

      // The newest year of the metadata, as a first visit opens on
      expect(mockFilterManagerInstance.filterByYear).toHaveBeenCalledWith(
        "2025",
        expect.any(Function),
      );
      expect(app.selectedYear).toBe("2025");
      for (const key of keys) {
        expect(app.store.get(key), key).toBe(defaults[key]);
      }
      // Through the one way to clear it, inside the same batch
      expect(mockPathSelectionInstance.clearSelection).toHaveBeenCalledTimes(1);
      expect(app.selectedPathIds.size).toBe(0);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("fits all the flights north up and flat once the year is in", async () => {
      await initializeApp(app);
      changeEverything();
      let publish!: (applied: boolean) => void;
      mockFilterManagerInstance.filterByYear.mockReturnValue(
        new Promise<boolean>((resolve) => {
          publish = resolve;
        }),
      );
      const fitBounds = mockMap(app).fitBounds;

      const reset = app.resetView();
      await Promise.resolve();
      expect(fitBounds).not.toHaveBeenCalled();
      publish(true);
      await reset;

      // The bounds and padding of the start view (see the initialize tests)
      expect(fitBounds).toHaveBeenCalledWith(
        [
          [8, 50],
          [10, 52],
        ],
        { padding: START_PADDING, pitch: 0 },
      );
      expectGestureEndedBefore(mockMap(app).stop, fitBounds);
      expect(app.map!.getBearing()).toBe(0);
      expect(app.map!.getPitch()).toBe(0);
    });

    it("closes the popups left open on the view of before", async () => {
      await initializeApp(app);
      switchYearsInOneBatch();
      changeEverything();
      mockAirportManagerInstance.closePopup.mockClear();
      mockLayerManagerInstance.closeSegmentPopup.mockClear();

      await app.resetView();

      expect(mockAirportManagerInstance.closePopup).toHaveBeenCalledOnce();
      expect(mockLayerManagerInstance.closeSegmentPopup).toHaveBeenCalledOnce();
    });

    it("leaves everything as it was when the year fails to load", async () => {
      await initializeApp(app);
      changeEverything();
      // FilterManager puts the dropdown back and changes nothing
      mockFilterManagerInstance.filterByYear.mockResolvedValue(false);
      const fitBounds = mockMap(app).fitBounds;

      await app.resetView();

      expect(fitBounds).not.toHaveBeenCalled();
      expect(app.map!.getPitch()).toBe(60);
      expect(app.selectedAircraft).toBe("D-ABCD");
      expect(app.threeDVisible).toBe(true);
      expect(app.globeVisible).toBe(true);
      expect(app.store.get("statsPanelVisible")).toBe(true);
      expect(app.isReset()).toBe(false);
    });

    it("leaves the camera to a filter change made while the year loads", async () => {
      await initializeApp(app);
      changeEverything();
      let settle!: (applied: boolean) => void;
      mockFilterManagerInstance.filterByYear.mockReturnValue(
        new Promise<boolean>((resolve) => {
          settle = resolve;
        }),
      );
      const fitBounds = mockMap(app).fitBounds;

      const reset = app.resetView();
      // Another year picked, and the camera moved, before the reset's
      // year is in: FilterManager drops the reset's year
      app.selectedYear = "2023";
      mockMap(app).jumpTo({ center: [9.5, 51], zoom: 3 });
      settle(false);
      await reset;

      expect(fitBounds).not.toHaveBeenCalled();
      expect(app.selectedYear).toBe("2023");
      expect(app.map!.getZoom()).toBe(3);
      expect(app.map!.getPitch()).toBe(60);
    });

    it("closes the cross-section, which a first visit does not show", async () => {
      await initializeApp(app);
      let open = true;
      const tool = {
        isOpen: () => open,
        toggle: vi.fn(() => {
          open = false;
          app.crossSectionLine = "";
        }),
      };
      featurePart(app, "crossSection", () => tool);
      app.crossSectionLine = "50,8,51,9";
      expect(app.isReset()).toBe(false);

      await app.resetView();

      expect(tool.toggle).toHaveBeenCalledTimes(1);
      expect(app.crossSectionLine).toBe("");
    });

    it("lets go of the line of a cross-section that has not opened yet", async () => {
      await initializeApp(app);
      // The line of a link, its tool still on its way with the bundle
      app.crossSectionLine = "50,8,51,9";

      await app.resetView();

      expect(app.crossSectionLine).toBe("");
    });

    it('opens on "all" years when there is no list of years', async () => {
      await initializeApp(app, defaultAirports, null);
      switchYearsInOneBatch();
      changeEverything();

      await app.resetView();

      expect(mockFilterManagerInstance.filterByYear).toHaveBeenCalledWith(
        "all",
        expect.any(Function),
      );
    });
  });

  describe("Reset view availability", () => {
    const button = (): HTMLElement =>
      document.getElementById("reset-view-btn")!;

    /**
     * Unavailable like Share mode and Replay: announced, which the stylesheet
     * dims; nothing is written into the button's own style
     */
    function expectAvailable(available: boolean): void {
      expect(button().getAttribute("aria-disabled")).toBe(String(!available));
      expect(button().style.opacity).toBe("");
    }

    /** A camera change by hand: the map says so once it has come to rest */
    function moveCamera(options: Parameters<MockMap["jumpTo"]>[0]): void {
      mockMap(app).jumpTo(options);
      mockMap(app).emit("moveend");
    }

    it("is unavailable on a first visit, where there is nothing to reset", async () => {
      await initializeApp(app);

      expectAvailable(false);
      expect(app.isReset()).toBe(true);
      // It says why, as Share mode does, and so does a press
      expect(button().title).toBe(RESET_VIEW_DONE_MESSAGE);
      await app.resetView();
      expect(toastMock.showToast).toHaveBeenCalledWith(RESET_VIEW_DONE_MESSAGE);
    });

    it.each([
      ["another year", () => (app.selectedYear = "2024")],
      ["an aircraft", () => (app.selectedAircraft = "D-ABCD")],
      ["a layer", () => (app.aviationVisible = true)],
      ["the heatmap off", () => (app.heatmapVisible = false)],
      ["3D flights", () => (app.threeDVisible = true)],
      ["the globe", () => (app.globeVisible = true)],
      ["the satellite imagery", () => (app.satelliteVisible = true)],
      ["the statistics", () => app.store.set("statsPanelVisible", true)],
      [
        "a selection",
        () => {
          app.selectedPathIds = new Set([...app.selectedPathIds, 1]);
        },
      ],
      ["a pan", () => moveCamera({ center: [9.5, 51] })],
      ["a zoom", () => moveCamera({ zoom: 3 })],
      ["a rotation", () => moveCamera({ bearing: 30 })],
      ["a tilt", () => moveCamera({ pitch: 40 })],
      ["a cross-section", () => (app.crossSectionLine = "50,8,51,9")],
    ])("is available after %s", async (_change, change) => {
      await initializeApp(app);

      change();

      expectAvailable(true);
    });

    it("is available while the cross-section is open without a line", async () => {
      await initializeApp(app);
      let open = false;
      featurePart(app, "crossSection", () => ({
        isOpen: () => open,
        toggle: vi.fn(),
      }));
      expectAvailable(false);

      // As the tool says when it opens
      open = true;
      app.syncResetButton();

      expectAvailable(true);
      expect(app.isReset()).toBe(false);
    });

    it("asks for the phone's bar again once its code could not be loaded", async () => {
      const bar = { refreshSheet: vi.fn(), destroy: vi.fn() };
      m.mobileBar.mountFor.mockReturnValue(bar);
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: true,
        query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      vi.mocked(loadPhone).mockResolvedValueOnce(null);
      await initializeApp(app);

      // Said, and the columns show after all (styles.css)
      await vi.waitFor(() =>
        expect(toastMock.showToast).toHaveBeenCalledWith(
          MOBILE_BAR_UNAVAILABLE_MESSAGE,
          "error",
        ),
      );
      expect(app.mobileBar).toBeNull();
      const unavailable = (): boolean =>
        document.body.classList.contains("mobile-bar-unavailable");
      expect(unavailable()).toBe(true);

      window.dispatchEvent(new Event("online"));

      await vi.waitFor(() => expect(app.mobileBar).toBe(bar));
      expect(unavailable()).toBe(false);
    });

    it("has the phone's open sheet read its row again", async () => {
      const bar = { refreshSheet: vi.fn(), destroy: vi.fn() };
      m.mobileBar.mountFor.mockReturnValue(bar);
      // The bar comes with the phone bundle in the phone layout alone
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: true,
        query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      await initializeApp(app);
      await vi.waitFor(() => expect(app.mobileBar).toBe(bar));
      bar.refreshSheet.mockClear();

      // The end of the first load and of a camera move are no store keys
      // the sheet follows
      moveCamera({ center: [9.5, 51] });

      expect(bar.refreshSheet).toHaveBeenCalledTimes(1);
    });

    it("stays unavailable through a move that ends where it started", async () => {
      await initializeApp(app);

      // Wrapped handing the view back as it was
      moveCamera({ center: [9, 51] });

      expectAvailable(false);
    });

    describe("in a window that changes its size", () => {
      /** Where the start view of the window it is turned to is */
      const turned = {
        center: new LngLat(9, 50.8),
        zoom: 1,
        bearing: 0,
      };

      beforeEach(async () => {
        vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
        await initializeApp(app);
        mockMap(app).cameraForBounds.mockReturnValue(turned);
      });

      /** Turn the phone: the window and then the map take on the size */
      function turn(): void {
        vi.stubGlobal("innerWidth", window.innerWidth + 100);
        mockMap(app).emit("resize");
        mockMap(app).emit("moveend");
      }

      it("fits the start view again", () => {
        turn();

        expect(mockMap(app).jumpTo).toHaveBeenCalledExactlyOnceWith(turned);
        // As it says, the map shows the start view
        expectAvailable(false);
        expect(mockAirportManagerInstance.panPopupAtRest).toHaveBeenCalled();
      });

      it("fits flights around the world where the map holds them", () => {
        // At the zoom where the world is as high as the map it stands on
        // the equator, and wraps the middle of what crosses 180 degrees
        const container = mockMap(app).getContainer();
        vi.spyOn(container, "clientHeight", "get").mockReturnValue(1024);
        mockMap(app).cameraForBounds.mockReturnValue({
          ...turned,
          center: new LngLat(182, 16),
          zoom: 0.4,
        });
        turn();

        const held = mockMap(app).jumpTo.mock.calls[0]![0];
        expect(held.zoom).toBeCloseTo(1, 6);
        expect((held.center as LngLat).lat).toBeCloseTo(0, 6);
        expectAvailable(false);
        moveCamera({ center: [-178, 0] });
        expectAvailable(false);
      });

      it("holds the edge of the world at that of the map", () => {
        const container = mockMap(app).getContainer();
        vi.spyOn(container, "clientHeight", "get").mockReturnValue(768);
        mockMap(app).cameraForBounds.mockReturnValue({
          ...turned,
          center: new LngLat(9, 70),
          zoom: 1,
        });
        turn();

        // 384 px, three eighths of the world, below its edge
        const held = mockMap(app).jumpTo.mock.calls[0]![0];
        expect(held.zoom).toBe(1);
        expect((held.center as LngLat).lat).toBeCloseTo(40.98, 2);
      });

      it("leaves a view the visitor moved to", () => {
        moveCamera({ center: [9.5, 51] });
        mockMap(app).jumpTo.mockClear();
        turn();

        expect(mockMap(app).jumpTo).not.toHaveBeenCalled();
        expectAvailable(true);
        expect(mockAirportManagerInstance.panPopupAtRest).toHaveBeenCalled();
      });

      it("waits for the statistics beside the map to close", () => {
        document.body.classList.add("stats-open");
        try {
          turn();
          expect(mockMap(app).jumpTo).not.toHaveBeenCalled();
          expectAvailable(false);
        } finally {
          document.body.classList.remove("stats-open");
        }

        mockMap(app).emit("resize");
        expect(mockMap(app).jumpTo).toHaveBeenCalledExactlyOnceWith(turned);
        expectAvailable(false);
      });

      it("leaves the popup the visitor moved the map away from", () => {
        mockAirportManagerInstance.popupWasWithin.mockReturnValueOnce(false);
        turn();

        expect(
          mockAirportManagerInstance.panPopupAtRest,
        ).not.toHaveBeenCalled();
      });

      it.each([
        ["has no room for it", undefined, innerHeight],
        ["is as low as over a keyboard", { ...turned, zoom: 0.2 }, 160],
      ])(
        "keeps the start view for the next size where one %s",
        (_, camera, height) => {
          vi.stubGlobal("innerHeight", height);
          mockMap(app).cameraForBounds.mockReturnValue(camera!);
          turn();
          expect(mockMap(app).jumpTo).not.toHaveBeenCalled();
          expectAvailable(false);

          vi.stubGlobal("innerHeight", 768);
          mockMap(app).cameraForBounds.mockReturnValue(turned);
          turn();
          expect(mockMap(app).jumpTo).toHaveBeenCalledExactlyOnceWith(turned);
          expectAvailable(false);
        },
      );

      it("leaves the map alone when only that is resized, as by an export", () => {
        mockMap(app).emit("resize");

        expect(mockMap(app).jumpTo).not.toHaveBeenCalled();
        expect(
          mockAirportManagerInstance.panPopupAtRest,
        ).not.toHaveBeenCalled();
      });

      it("fits it once a mode has given the map back", () => {
        app.store.set("wrappedVisible", true);
        turn();
        expect(mockMap(app).jumpTo).not.toHaveBeenCalled();

        app.store.set("wrappedVisible", false);
        mockMap(app).emit("resize");
        expect(mockMap(app).jumpTo).toHaveBeenCalledExactlyOnceWith(turned);
      });

      it("fits it once a replay has flown the camera back to it", () => {
        app.store.set("replayActive", true);
        turn();
        expect(mockMap(app).jumpTo).not.toHaveBeenCalled();

        app.store.set("replayActive", false);
        mockMap(app).emit("moveend");
        expect(mockMap(app).jumpTo).toHaveBeenCalledExactlyOnceWith(turned);
      });

      it("fits it again for a size the map takes on after the frame", () => {
        const frames: (() => void)[] = [];
        vi.stubGlobal("requestAnimationFrame", (run: () => void) =>
          frames.push(run),
        );
        turn();
        // Turned back before the frame, while the map has the size of before
        vi.stubGlobal("innerWidth", window.innerWidth - 100);
        frames.shift()!();
        mockMap(app).emit("resize");
        frames.shift()!();

        expect(mockMap(app).jumpTo).toHaveBeenCalledTimes(2);
      });

      it("waits for the flights of a link to be framed", () => {
        Object.assign(mockStateManagerInstance, { unframed: true });
        try {
          turn();
          expect(mockMap(app).jumpTo).not.toHaveBeenCalled();
        } finally {
          Object.assign(mockStateManagerInstance, { unframed: false });
        }
      });
    });

    it("is unavailable again once the fit of a reset has ended", async () => {
      await initializeApp(app);
      app.aviationVisible = true;
      moveCamera({ center: [9.5, 51], zoom: 3, bearing: 30, pitch: 40 });
      mockFilterManagerInstance.filterByYear.mockImplementation(
        (_year: string, also?: () => void) => {
          app.store.batch(() => also?.());
          return Promise.resolve(true);
        },
      );

      mockStateManagerInstance.unread = true;
      await app.resetView();
      // The visitor's own move, also where no switch changed
      expect(mockStateManagerInstance.unread).toBe(false);

      // The store is back, the camera still on its way to the start view
      expectAvailable(true);
      mockMap(app).emit("moveend");
      expectAvailable(false);
    });

    it("does nothing when pressed with nothing to reset", async () => {
      await initializeApp(app);

      await app.resetView();

      expect(mockFilterManagerInstance.filterByYear).not.toHaveBeenCalled();
      expect(mockMap(app).fitBounds).not.toHaveBeenCalled();
    });

    it("is available on a page a link opens somewhere else", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        center: { lat: 50.5, lng: 8.5 },
        zoom: 12,
      });

      await initializeApp(app);

      expectAvailable(true);
    });

    it("is unavailable on a reload of the start view", async () => {
      // What a first visit saves: the centre of the bounds, at the zoom of
      // the fit (the mock's fit keeps the zoom, 0 here, one below the state)
      mockStateManagerInstance.loadState.mockReturnValue({
        center: { lat: 51, lng: 9 },
        zoom: 1,
      });

      await initializeApp(app);

      expectAvailable(false);
    });

    it("leaves the button to a running replay and takes it back after", async () => {
      await initializeApp(app);
      app.replayActive = true;

      // The replay has disabled it; the move does not touch it
      moveCamera({ bearing: 30 });
      expect(button().getAttribute("aria-disabled")).toBe("true");

      app.replayActive = false;
      expectAvailable(true);
    });

    it("is unavailable until the first load is over", async () => {
      // The actions that need data wait for it (ui/actions.ts), and a
      // pressed Reset view switched the year under the load
      mockStateManagerInstance.loadState.mockReturnValue({
        aviationVisible: true,
      });
      const during: boolean[] = [];
      app.store.subscribe("currentData", () => during.push(app.canResetView()));

      await initializeApp(app);

      expect(during).toEqual([false]);
      expectAvailable(true);
    });

    it("is available when the first year failed to load", async () => {
      // An empty map is not what a first visit shows, and Reset view loads
      // the newest year again; it was left unavailable as if all was well
      await initializeApp(app, defaultAirports, defaultMetadata, null);

      expect(app.currentData).toBeNull();
      expect(app.isReset()).toBe(false);
      expectAvailable(true);
    });
  });

  describe("airspeed availability", () => {
    it("sets the airspeed range before the dataset draws the layers", async () => {
      let range: unknown = null;
      app.store.subscribe("currentData", () => {
        range = { ...app.airspeedRange };
      });

      await initializeApp(app);

      expect(app.airspeedRange).toEqual({ min: 0, max: 150 });
      expect(range).toEqual({ min: 0, max: 150 });
      const btn = document.getElementById("airspeed-btn") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      // The button state itself follows the store
      expect(btn.style.opacity).toBe("");
      expect(btn.getAttribute("aria-pressed")).toBe("false");
    });

    it("marks the airspeed button unavailable without timing data", async () => {
      await initializeApp(app, defaultAirports, {
        ...defaultMetadata,
        max_groundspeed_knots: 0,
      });

      const btn = document.getElementById("airspeed-btn") as HTMLButtonElement;
      expect(btn.getAttribute("aria-disabled")).toBe("true");
      expect(
        mockLayerManagerInstance.updateAirspeedLegend,
      ).not.toHaveBeenCalled();
    });

    it("releases a restored speed layer without timing data (regression)", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        airspeedVisible: true,
      });

      await initializeApp(app, defaultAirports, {
        ...defaultMetadata,
        max_groundspeed_knots: 0,
      });

      // The button is unavailable, so a pressed state could never have been
      // released, and the empty layer showed a legend with placeholders
      expect(app.airspeedVisible).toBe(false);
      expect(app.airspeedLayer.isVisible()).toBe(false);
      expect(visibility(app, "paths-airspeed")).toBe("none");
      const btn = document.getElementById("airspeed-btn") as HTMLButtonElement;
      expect(btn.getAttribute("aria-disabled")).toBe("true");
      expect(btn.getAttribute("aria-pressed")).toBe("false");
      expect(document.getElementById("airspeed-legend")!.hidden).toBe(true);
    });

    it("keeps the airspeed button lit when airspeed is visible", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        airspeedVisible: true,
      });

      await initializeApp(app);

      const btn = document.getElementById("airspeed-btn") as HTMLButtonElement;
      expect(btn.classList.contains("active")).toBe(true);
      expect(btn.getAttribute("aria-pressed")).toBe("true");
    });
  });

  describe("restored layer state", () => {
    it("keeps altitude alone when both colour layers are restored", async () => {
      // `v=111111111` turned both on, which the toggles never leave
      mockStateManagerInstance.loadState.mockReturnValue({
        altitudeVisible: true,
        airspeedVisible: true,
      });

      await initializeApp(app);

      expect(app.altitudeVisible).toBe(true);
      expect(app.airspeedVisible).toBe(false);
      expect(
        document.getElementById("airspeed-btn")!.getAttribute("aria-pressed"),
      ).toBe("false");
    });

    it("adds the altitude layer and shows its legend", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        altitudeVisible: true,
      });

      await initializeApp(app);

      expect(app.altitudeVisible).toBe(true);
      // The layer manager shows the colour layers the store asks for
      expect(mockLayerManagerInstance.syncModes).toHaveBeenCalled();
      expect(document.getElementById("altitude-legend")!.hidden).toBe(false);
      expect(document.getElementById("airspeed-legend")!.hidden).toBe(true);
    });

    it("steps the heatmap back for a restored colour layer", async () => {
      // Nothing toggled anything here: the emphasis follows the store keys,
      // not the control that usually writes them
      mockStateManagerInstance.loadState.mockReturnValue({
        altitudeVisible: true,
      });

      await initializeApp(app);

      expect(mockDataManagerInstance.applyHeatmapEmphasis).toHaveBeenCalled();
    });

    it("steps it back again when a colour layer is switched off", async () => {
      await initializeApp(app);
      mockDataManagerInstance.applyHeatmapEmphasis.mockClear();

      app.altitudeVisible = true;
      app.altitudeVisible = false;

      expect(
        mockDataManagerInstance.applyHeatmapEmphasis,
      ).toHaveBeenCalledTimes(2);
    });

    it("adds the airspeed layer and shows its legend", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        airspeedVisible: true,
      });

      await initializeApp(app);

      expect(app.airspeedVisible).toBe(true);
      expect(mockLayerManagerInstance.syncModes).toHaveBeenCalled();
      expect(document.getElementById("airspeed-legend")!.hidden).toBe(false);
    });

    it("keeps the legends in step with the store after initialization", async () => {
      await initializeApp(app);
      const legend = document.getElementById("altitude-legend")!;
      expect(legend.hidden).toBe(true);

      app.altitudeVisible = true;
      expect(legend.hidden).toBe(false);

      app.altitudeVisible = false;
      expect(legend.hidden).toBe(true);
    });

    it("shows the aviation layer when visible", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        aviationVisible: true,
      });

      await initializeApp(app);

      expect(visibility(app, "aviation")).toBe("visible");
    });

    it("creates the aviation layer hidden otherwise", async () => {
      await initializeApp(app);

      expect(app.aviationLayer.isVisible()).toBe(false);
      expect(visibility(app, "aviation")).toBe("none");
    });

    it("hides the airport markers when airports are not visible", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        airportsVisible: false,
      });

      await initializeApp(app);

      expect(app.airportLayer.isVisible()).toBe(false);
      expect(
        mockMap(app).getContainer().classList.contains("airports-hidden"),
      ).toBe(true);
    });

    it("shows the airport markers by default", async () => {
      await initializeApp(app);

      expect(
        mockMap(app).getContainer().classList.contains("airports-hidden"),
      ).toBe(false);
    });

    it("restores selected paths and share mode into the store", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        selectedPathIds: [1, 2],
        isolateSelection: true,
      });

      await initializeApp(app, defaultAirports, defaultMetadata, {
        ...defaultData,
        path_info: [...defaultData.path_info, { id: 2, year: 2025 }],
      });

      expect([...app.selectedPathIds]).toEqual([1, 2]);
      expect(app.isolateSelection).toBe(true);
    });

    // What the first load keeps of a restored selection is FilterManager's
    // (see loadShownYear), and tested with it in appInitializer.test.ts

    it("drops a restored isolate flag without a selection (regression)", async () => {
      // A link written before path ids were versioned loses its paths but
      // still carries the isolate flag
      mockStateManagerInstance.loadState.mockReturnValue({
        isolateSelection: true,
      });

      await initializeApp(app);

      expect(app.isolateSelection).toBe(false);
    });

    it("restores the stats panel and starts its manager", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        statsPanelVisible: true,
      });

      await initializeApp(app);

      expect(app.store.get("statsPanelVisible")).toBe(true);
      await vi.waitFor(() =>
        expect(app.statsManager).toBe(mockStatsManagerInstance),
      );
    });

    it("leaves the stats panel closed, and its code unloaded, when not saved", async () => {
      await initializeApp(app);

      expect(app.store.get("statsPanelVisible")).toBe(false);
      expect(loadWrapped).not.toHaveBeenCalled();
      expect(app.statsManager).toBeUndefined();
    });

    it("reopens the wrapped modal after a delay when it was open", async () => {
      vi.useFakeTimers();
      mockStateManagerInstance.loadState.mockReturnValue({
        wrappedVisible: true,
      });

      await initializeApp(app);

      expect(mockWrappedManagerInstance.showWrapped).not.toHaveBeenCalled();
      // The timer fetches the Wrapped bundle first, so let the promise settle
      await vi.advanceTimersByTimeAsync(500);
      expect(mockWrappedManagerInstance.showWrapped).toHaveBeenCalledTimes(1);
      // From then on the saves write what the store says
      expect(app.savedState).not.toHaveProperty("wrappedVisible");
    });

    it("does not reopen the wrapped modal over a load that failed", async () => {
      vi.useFakeTimers();
      mockStateManagerInstance.loadState.mockReturnValue({
        wrappedVisible: true,
      });

      await initializeApp(app, defaultAirports, defaultMetadata, null);
      await vi.advanceTimersByTimeAsync(500);

      expect(mockWrappedManagerInstance.showWrapped).not.toHaveBeenCalled();
      expect(app.savedState).not.toHaveProperty("wrappedVisible");
    });

    it("is done with the restore of the wrapped modal when it fails to open", async () => {
      vi.useFakeTimers();
      mockStateManagerInstance.loadState.mockReturnValue({
        wrappedVisible: true,
      });
      mockWrappedManagerInstance.showWrapped.mockImplementationOnce(() => {
        throw new Error("no dialog");
      });

      await initializeApp(app);
      await vi.advanceTimersByTimeAsync(500);

      // A save writes what the store says, not the flag restored
      expect(app.savedState).not.toHaveProperty("wrappedVisible");
    });

    it("does not reopen the wrapped modal once the app is destroyed", async () => {
      vi.useFakeTimers();
      mockStateManagerInstance.loadState.mockReturnValue({
        wrappedVisible: true,
      });

      await initializeApp(app);
      app.destroy();
      await vi.advanceTimersByTimeAsync(500);

      expect(mockWrappedManagerInstance.showWrapped).not.toHaveBeenCalled();
      // Neither feature was ever opened, so neither manager exists; destroy
      // has to cope with that rather than reach through an undefined
      expect(mockReplayManagerInstance.destroy).not.toHaveBeenCalled();
      expect(mockWrappedManagerInstance.destroy).not.toHaveBeenCalled();
    });

    /** A pointer of `pointerType` coming onto `element`, or leaving it */
    const point = (
      element: Element,
      pointerType = "mouse",
      type = "pointerenter",
    ): void => {
      element.dispatchEvent(new PointerEvent(type, { pointerType }));
    };

    /**
     * Whether a focus is the keyboard's, as :focus-visible says, which
     * jsdom works out from the events before it
     */
    const keyboardFocus = (visible: boolean): void => {
      const matches = Element.prototype.matches;
      vi.spyOn(Element.prototype, "matches").mockImplementation(function (
        this: Element,
        selector: string,
      ) {
        return selector === ":focus-visible"
          ? visible
          : matches.call(this, selector);
      });
    };

    it("fetches Wrapped's code as its button is pointed at for a moment or focused", async () => {
      vi.useFakeTimers();
      const button = document.createElement("button");
      button.id = "wrapped-btn";
      const tab = document.createElement("button");
      tab.id = "mobile-tab-wrapped";
      const other = document.createElement("button");
      document.body.append(button, tab, other);
      keyboardFocus(true);
      await initializeApp(app);
      vi.mocked(loadWrapped).mockClear();

      point(button);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS - 1);
      expect(loadWrapped).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(loadWrapped).toHaveBeenCalledTimes(1);
      // The keyboard's focus at once, on the phone's tab as well
      tab.focus();
      point(other);
      expect(loadWrapped).toHaveBeenCalledTimes(2);
    });

    it("fetches the feature bundle as a control that needs it, or a flight's row, is pointed at for a moment or focused", async () => {
      vi.useFakeTimers();
      const replay = document.createElement("button");
      replay.id = "replay-btn";
      const row = document.createElement("button");
      row.className = "flight-btn";
      const other = document.createElement("button");
      other.id = "heatmap-btn";
      const held = document.createElement("button");
      held.id = "hotspot-tour-btn";
      held.setAttribute("aria-disabled", "true");
      // A row of the phone's sheet stands for the button it names
      const sheetRow = document.createElement("button");
      sheetRow.dataset["row"] = "cross-section";
      document.body.append(replay, row, other, held, sheetRow);
      keyboardFocus(true);
      await initializeApp(app);
      vi.mocked(loadFeatures).mockClear();

      point(other);
      other.focus();
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadFeatures).not.toHaveBeenCalled();

      // On its way past, a pointer leaves before the moment is up
      point(replay);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS - 1);
      point(replay, "mouse", "pointerleave");
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadFeatures).not.toHaveBeenCalled();
      // A touch is followed by its tap, if it is one, and a control that
      // cannot act needs nothing
      point(replay, "touch");
      point(held);
      held.focus();
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadFeatures).not.toHaveBeenCalled();

      point(replay);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadFeatures).toHaveBeenCalledTimes(1);
      point(sheetRow);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadFeatures).toHaveBeenCalledTimes(2);
      row.focus();
      expect(loadFeatures).toHaveBeenCalledTimes(3);
    });

    it("fetches the code of share tokens as Copy link, or its row of the phone's sheet, is pointed at", async () => {
      vi.useFakeTimers();
      const link = document.createElement("button");
      link.id = "share-btn";
      const sheetRow = document.createElement("button");
      sheetRow.dataset["row"] = "share";
      document.body.append(link, sheetRow);
      await initializeApp(app);
      vi.mocked(loadExtras).mockClear();

      point(link);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      point(sheetRow);
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      expect(loadExtras).toHaveBeenCalledTimes(2);
    });

    it("passes over the document, which a pointer enters as well", async () => {
      vi.useFakeTimers();
      await initializeApp(app);
      vi.mocked(loadFeatures).mockClear();
      const errors: unknown[] = [];
      const onError = (event: ErrorEvent): void => {
        errors.push(event.error);
      };
      window.addEventListener("error", onError);

      for (const type of ["pointerenter", "pointerleave", "focus"]) {
        document.dispatchEvent(
          new PointerEvent(type, { pointerType: "mouse" }),
        );
      }
      await vi.advanceTimersByTimeAsync(PICK_INTENT_MS);
      window.removeEventListener("error", onError);

      expect(errors).toEqual([]);
      expect(loadFeatures).not.toHaveBeenCalled();
      expect(loadExtras).not.toHaveBeenCalled();
    });

    it("leaves a focus that is not the keyboard's to the press that made it", async () => {
      const replay = document.createElement("button");
      replay.id = "replay-btn";
      document.body.append(replay);
      await initializeApp(app);
      vi.mocked(loadFeatures).mockClear();
      keyboardFocus(false);

      replay.focus();

      expect(loadFeatures).not.toHaveBeenCalled();
    });

    it("restores the map view from saved center and zoom", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        center: { lat: 50.5, lng: 8.5 },
        zoom: 12,
      });

      await initializeApp(app);

      // Longitude first, and one level below the zoom the state carries
      expect(mockMap(app).options).toMatchObject({
        center: [8.5, 50.5],
        zoom: 11,
      });
      expect(mockMap(app).options).not.toHaveProperty("bounds");
    });

    it("treats a saved zoom of 0 as a view, not as a missing one", async () => {
      mockStateManagerInstance.loadState.mockReturnValue({
        center: { lat: 50.5, lng: 8.5 },
        zoom: 0,
      });

      await initializeApp(app);

      // State zoom 0 is below what the map can show, so it opens as far
      // out as the map goes rather than at the default zoom
      expect(mockMap(app).options).toMatchObject({
        center: [8.5, 50.5],
        zoom: 0,
      });
      expect(mockMap(app).options).not.toHaveProperty("bounds");
    });

    it("centres a link that carries no zoom at the default zoom", async () => {
      // A hand-written or cut-short link: lat and lng, no z
      mockStateManagerInstance.loadState.mockReturnValue({
        center: { lat: 50.5, lng: 8.5 },
      });

      await initializeApp(app);

      expect(mockMap(app).options).toMatchObject({
        center: [8.5, 50.5],
        zoom: 9,
      });
      expect(mockMap(app).options).not.toHaveProperty("bounds");
    });

    it("fits the configured bounds without a saved view", async () => {
      await initializeApp(app);

      expect(mockMap(app).options).toMatchObject({
        bounds: [
          [8, 50],
          [10, 52],
        ],
        fitBoundsOptions: { padding: START_PADDING },
      });
      expect(mockMap(app).options).not.toHaveProperty("center");
      expect(mockMap(app).options).not.toHaveProperty("zoom");
    });
  });
});

describe("startViewPadding", () => {
  /** Have the safe area's probe measure `top` and `bottom` */
  const insets = (top: number, bottom: number) =>
    measureSafeArea({ top, bottom });

  beforeEach(() => resetSafeArea());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("style");
    resetSafeArea();
  });

  it("counts no inset on top of what the panels' padding holds already", () => {
    // mapChromePadding takes the safe area in (see its own tests)
    insets(59, 34);

    expect(startViewPadding(document.body)).toEqual(START_PADDING);
  });

  it("keeps the flights clear of a phone's bar, by its height in the stylesheet", () => {
    insets(59, 34);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, query }));
    document.documentElement.style.setProperty("--mobile-bar-h", "56px");

    // The bar is not on the page yet when the first view is fitted
    expect(startViewPadding(document.body).bottom).toBe(48 + 56);

    // Nor is the summary over it, which hid the southernmost airport of a
    // phone nearly as wide as high
    document.documentElement.style.setProperty("--summary-h", "44px");
    expect(startViewPadding(document.body).bottom).toBe(48 + 56 + 44);
  });
});

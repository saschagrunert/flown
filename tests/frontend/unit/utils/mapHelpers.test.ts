import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Map as MapLibreMap, Popup as MapLibrePopup } from "maplibre-gl";
import {
  cameraDistanceRatio,
  closeWhenBehindGlobe,
  createActivationFilter,
  cssVar,
  DOUBLE_TAP_MS,
  FIELDS,
  firstSymbolLayerId,
  followContextLoss,
  fromLngLat,
  isBehindGlobe,
  isOnMarker,
  isPageEscape,
  keepMarkerTapsFromZoom,
  mapSize,
  mapZoomToState,
  onMapReady,
  panPopupIntoView,
  endRailSlide,
  slideMapBesideRail,
  stateZoomToMap,
  toBounds,
  toLngLat,
  toLngLatAfter,
  unwrapLng,
  whenContextRestored,
  whenMapComplete,
  whenStyleReady,
  withoutValidation,
} from "../../../../flown/frontend/utils/mapHelpers";
import {
  LngLat,
  Map as MockMap,
  Popup as MockPopup,
  mockControl,
  resetMapLibreMock,
} from "../../../mocks/maplibre-gl";
import { measureSafeArea, expectGestureEndedBefore } from "../../testHelpers";
import { mercatorY } from "../../../../flown/frontend/utils/mercator";
import { resetSafeArea } from "../../../../flown/frontend/utils/safeArea";
import { logError } from "../../../../flown/frontend/utils/logger";

vi.mock("../../../../flown/frontend/utils/logger", () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
}));

/** A mock map, typed the way the helpers take it */
function mapStub(options: Record<string, unknown> = {}): MapLibreMap & MockMap {
  const container = document.createElement("div");
  document.body.append(container);
  return new MockMap({
    container,
    style: "style.json",
    ...options,
  }) as MapLibreMap & MockMap;
}

function rect(
  left: number,
  top: number,
  right: number,
  bottom: number,
): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  };
}

describe("mapSize", () => {
  it("measures the container once, and again after the map resized", () => {
    const map = mapStub();
    let width = 800;
    const reads = vi.fn();
    Object.defineProperty(map.getContainer(), "clientWidth", {
      get: () => {
        reads();
        return width;
      },
    });
    Object.defineProperty(map.getContainer(), "clientHeight", {
      value: 600,
    });

    expect(mapSize(map)).toEqual({ width: 800, height: 600 });
    mapSize(map);
    mapSize(map);
    // Asked in every frame of the replay's camera, it lays nothing out
    expect(reads).toHaveBeenCalledTimes(1);

    width = 400;
    expect(mapSize(map).width).toBe(800);
    map.emit("resize");
    expect(mapSize(map)).toEqual({ width: 400, height: 600 });
    expect(reads).toHaveBeenCalledTimes(2);
    // One listener per map, however often it resizes
    map.emit("resize");
    mapSize(map);
    expect(map.listenerCount("resize")).toBe(1);
  });
});

describe("mapHelpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetMapLibreMock();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("style");
  });

  describe("coordinates", () => {
    it("swaps latitude-first data into MapLibre's order and back", () => {
      expect(toLngLat([50.1, 8.6])).toEqual([8.6, 50.1]);
      expect(fromLngLat({ lng: 8.6, lat: 50.1 })).toEqual([50.1, 8.6]);
    });

    it("drops an altitude behind the pair", () => {
      expect(toLngLat([50.1, 8.6, 1200])).toEqual([8.6, 50.1]);
    });

    it("takes a longitude to the copy of the world nearest another", () => {
      expect(unwrapLng(-179.9, 179.9)).toBeCloseTo(180.1, 9);
      expect(unwrapLng(179.9, -179.9)).toBeCloseTo(-180.1, 9);
      expect(unwrapLng(8.6, 8.5)).toBe(8.6);
      expect(unwrapLng(8.6, 368.5)).toBe(368.6);
    });

    it("carries a line on across the antimeridian instead of round the world", () => {
      const first = toLngLatAfter([60, 179.9], undefined);
      const second = toLngLatAfter([60.1, -179.9], first);
      expect(first).toEqual([179.9, 60]);
      expect(second[0]).toBeCloseTo(180.1, 9);
      expect(second[1]).toBe(60.1);
      expect(toLngLatAfter([60.2, -179.8], second)[0]).toBeCloseTo(180.2, 9);
    });

    it("turns the configured bounds into south-west and north-east", () => {
      expect(
        toBounds([
          [49, 7],
          [51, 9],
        ]),
      ).toEqual([
        [7, 49],
        [9, 51],
      ]);
    });
  });

  describe("zoom units", () => {
    it("keeps saved state one level above the map", () => {
      expect(stateZoomToMap(10)).toBe(9);
      expect(mapZoomToState(9)).toBe(10);
      expect(mapZoomToState(stateZoomToMap(12.25))).toBe(12.25);
    });
  });

  describe("whenStyleReady", () => {
    it("resolves with the map on style.load", async () => {
      mockControl.autoLoadStyle = false;
      const map = mapStub();
      const ready = vi.fn();
      void whenStyleReady(map).then(ready);

      await Promise.resolve();
      expect(ready).not.toHaveBeenCalled();

      map.finishStyleLoad();
      await Promise.resolve();
      expect(ready).toHaveBeenCalledWith(map);
    });
  });

  describe("onMapReady", () => {
    it("runs with the map once it is ready, unless the app is gone by then", async () => {
      const map = mapStub();
      const lifetime = new AbortController();
      const ready = vi.fn();
      const app = { mapReady: Promise.resolve(map), signal: lifetime.signal };
      onMapReady(app, "Test", ready);
      await Promise.resolve();
      expect(ready).toHaveBeenCalledWith(map);

      lifetime.abort();
      const late = vi.fn();
      onMapReady(app, "Test", late);
      await Promise.resolve();
      expect(late).not.toHaveBeenCalled();
    });

    it("logs what it throws, and leaves a map that never got ready alone", async () => {
      const failure = new Error("no source");
      onMapReady({ mapReady: Promise.resolve(mapStub()) }, "Test", () => {
        throw failure;
      });
      const never = vi.fn();
      onMapReady(
        { mapReady: Promise.reject(new Error("gone")) },
        "Test",
        never,
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(logError).toHaveBeenCalledWith(
        "Test: the map got ready, but not for them",
        failure,
      );
      expect(never).not.toHaveBeenCalled();
    });
  });

  describe("onMapReady during a lost WebGL context", () => {
    it("runs once the style is back, once however often it is lost", async () => {
      const map = mapStub();
      await whenStyleReady(map);
      followContextLoss(map);
      const lifetime = new AbortController();
      const app = { mapReady: Promise.resolve(map), signal: lifetime.signal };
      const ready = vi.fn();
      map.emit("webglcontextlost");
      onMapReady(app, "Test", ready);
      await Promise.resolve();
      expect(ready).not.toHaveBeenCalled();

      // Lost again before the style was back
      map.emit("webglcontextrestored");
      map.emit("webglcontextlost");
      expect(ready).not.toHaveBeenCalled();
      map.emit("webglcontextrestored");
      map.emit("style.load");
      expect(ready).toHaveBeenCalledTimes(1);
      expect(ready).toHaveBeenCalledWith(map);

      map.emit("webglcontextlost");
      const late = vi.fn();
      onMapReady(app, "Test", late);
      await Promise.resolve();
      lifetime.abort();
      map.emit("webglcontextrestored");
      map.emit("style.load");
      expect(ready).toHaveBeenCalledTimes(1);
      // Not for an app that is gone by then
      expect(late).not.toHaveBeenCalled();
    });

    it("runs though the context was lost and is on its way back", async () => {
      // MapLibre has said it is restored, and loads the style a frame after
      const map = mapStub();
      await whenStyleReady(map);
      followContextLoss(map);
      map.emit("webglcontextlost");
      map.emit("webglcontextrestored");
      const ready = vi.fn();
      onMapReady({ mapReady: Promise.resolve(map) }, "Test", ready);
      await Promise.resolve();
      expect(ready).not.toHaveBeenCalled();

      map.emit("style.load");
      expect(ready).toHaveBeenCalledTimes(1);
    });
  });

  describe("whenContextRestored", () => {
    it("calls back once the style is back after a lost context, until the signal aborts", () => {
      const map = mapStub();
      const lifetime = new AbortController();
      const restored = vi.fn();
      whenContextRestored(map, restored, lifetime.signal);

      map.emit("webglcontextrestored");
      expect(restored).not.toHaveBeenCalled();
      map.emit("style.load");
      expect(restored).toHaveBeenCalledTimes(1);

      // A style on its way as the app goes is not followed either
      map.emit("webglcontextrestored");
      lifetime.abort();
      map.emit("style.load");
      map.emit("webglcontextrestored");
      map.emit("style.load");
      expect(restored).toHaveBeenCalledTimes(1);
      expect(map.listenerCount("webglcontextrestored")).toBe(0);
    });
  });

  describe("whenMapComplete", () => {
    it("does not take the old view's tiles for the new one's right after a jump", async () => {
      // The sources are only marked to be updated: the tiles held are the
      // old view's, all loaded, and `loaded` is false until the next frame
      const map = mapStub();
      vi.spyOn(map, "areTilesLoaded").mockReturnValue(true);
      vi.spyOn(map, "loaded").mockReturnValue(false);
      const complete = vi.fn();
      void whenMapComplete(map, () => true).then(complete);
      await Promise.resolve();
      expect(complete).not.toHaveBeenCalled();

      // In a frame the tiles are the new view's; `loaded` waiting on the
      // labels as well does not hold it up
      map.emit("render");
      await Promise.resolve();
      expect(complete).toHaveBeenCalledTimes(1);
    });

    it("resolves at the frame that completes the map, or at once on abort", async () => {
      const map = mapStub();
      vi.spyOn(map, "areTilesLoaded").mockReturnValue(false);
      const renders = map.listenerCount("render");
      const complete = vi.fn();
      void whenMapComplete(map, () => true).then(complete);
      map.emit("render");
      await Promise.resolve();
      expect(complete).not.toHaveBeenCalled();

      vi.mocked(map.areTilesLoaded).mockReturnValue(true);
      map.emit("render");
      await Promise.resolve();
      expect(complete).toHaveBeenCalledTimes(1);
      expect(map.listenerCount("render")).toBe(renders);

      // A caller that no longer waits takes its listener off with it
      vi.mocked(map.areTilesLoaded).mockReturnValue(false);
      const waiting = new AbortController();
      const given = vi.fn();
      void whenMapComplete(map, () => true, [], 5000, waiting.signal).then(
        given,
      );
      expect(map.listenerCount("render")).toBe(renders + 1);
      waiting.abort();
      await Promise.resolve();
      expect(given).toHaveBeenCalledTimes(1);
      expect(map.listenerCount("render")).toBe(renders);
    });
  });

  describe("firstSymbolLayerId", () => {
    it("names the lowest label layer", async () => {
      const map = mapStub({
        style: {
          version: 8,
          sources: {},
          layers: [
            { id: "land", type: "background" },
            { id: "roads", type: "line" },
            { id: "road-names", type: "symbol" },
            { id: "places", type: "symbol" },
          ],
        },
      });
      await whenStyleReady(map);

      expect(firstSymbolLayerId(map)).toBe("road-names");
    });

    it("is undefined for a style without labels", async () => {
      const map = mapStub({
        style: {
          version: 8,
          sources: {},
          layers: [{ id: "land", type: "background" }],
        },
      });
      await whenStyleReady(map);

      expect(firstSymbolLayerId(map)).toBeUndefined();
    });
  });

  describe("panPopupIntoView", () => {
    function openPopup(
      map: MapLibreMap & MockMap,
      box: DOMRect,
    ): MapLibrePopup {
      vi.spyOn(map.getContainer(), "getBoundingClientRect").mockReturnValue(
        rect(0, 0, 800, 600),
      );
      const popup = new MockPopup().setLngLat([8, 50]).addTo(map);
      vi.spyOn(popup.getElement(), "getBoundingClientRect").mockReturnValue(
        box,
      );
      return popup as unknown as MapLibrePopup;
    }

    it("leaves a popup that is inside the padding alone", () => {
      const map = mapStub();
      panPopupIntoView(map, openPopup(map, rect(100, 100, 300, 300)), 16);

      expect(map.panBy).not.toHaveBeenCalled();
      // Nor is a drag of the user's ended for nothing
      expect(map.stop).not.toHaveBeenCalled();
    });

    it("leaves a map without its WebGL context alone", () => {
      const map = mapStub();
      followContextLoss(map);
      map.emit("webglcontextlost");
      const popup = openPopup(map, rect(-20, 6, 180, 200));
      map.getProjection.mockImplementation(() => {
        throw new TypeError("no style");
      });

      expect(() => panPopupIntoView(map, popup, 16)).not.toThrow();
      expect(map.panBy).not.toHaveBeenCalled();
    });

    it("pans by what sticks out at the top left, plus the padding", () => {
      const map = mapStub();
      panPopupIntoView(map, openPopup(map, rect(-20, 6, 180, 200)), 16);

      expect(map.panBy).toHaveBeenCalledWith([-36, -10], { animate: true });
      // Not as its content changes, which may be under a drag
      expect(map.stop).not.toHaveBeenCalled();
    });

    it("ends the gesture before the pan of a popup the user opened", () => {
      const map = mapStub();
      const popup = openPopup(map, rect(-20, 6, 180, 200));
      panPopupIntoView(map, popup, 16, true, true);

      expectGestureEndedBefore(map.stop, map.panBy);
    });

    it("pans by what sticks out at the bottom right", () => {
      const map = mapStub();
      panPopupIntoView(
        map,
        openPopup(map, rect(600, 400, 820, 590)),
        16,
        false,
      );

      expect(map.panBy).toHaveBeenCalledWith([36, 6], { animate: false });
    });

    it("shows the start of a popup larger than the map", () => {
      const map = mapStub();
      panPopupIntoView(map, openPopup(map, rect(-50, 100, 900, 300)), 16);

      expect(map.panBy).toHaveBeenCalledWith([-66, 0], { animate: true });
    });

    it("never pans the start of a taller popup out for its end (regression)", () => {
      // It opened with its title in view, and the pan for what stuck out at
      // the bottom took the title and the close button off the screen
      const map = mapStub();
      panPopupIntoView(map, openPopup(map, rect(100, 100, 300, 900)), 16);

      expect(map.panBy).toHaveBeenCalledWith([0, 84], { animate: true });
    });

    it("puts a popup in the middle of a map without room for the padding", () => {
      const map = mapStub();
      // 40 px beside it on either side of the 800, and 16 at the least
      panPopupIntoView(map, openPopup(map, rect(5, 100, 725, 300)), 50);
      expect(map.panBy).toHaveBeenLastCalledWith([-35, 0], { animate: true });
      panPopupIntoView(map, openPopup(map, rect(5, 100, 795, 300)), 50);
      expect(map.panBy).toHaveBeenLastCalledWith([-11, 0], { animate: true });
    });

    it("keeps a popup above the phone's bar", () => {
      const bar = document.createElement("nav");
      bar.id = "mobile-bar";
      document.body.append(bar);
      const box = vi.spyOn(bar, "getBoundingClientRect");
      try {
        const map = mapStub();
        box.mockReturnValue(rect(0, 544, 800, 600));
        panPopupIntoView(map, openPopup(map, rect(100, 300, 300, 560)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([0, 32], { animate: true });

        // Hidden in the wide layout, it has no box
        box.mockReturnValue(rect(0, 0, 0, 0));
        map.panBy.mockClear();
        panPopupIntoView(map, openPopup(map, rect(100, 300, 300, 560)), 16);
        expect(map.panBy).not.toHaveBeenCalled();
      } finally {
        bar.remove();
      }
    });

    it("keeps a popup below the cue of the visitor's own flights", () => {
      const cue = document.createElement("div");
      cue.id = "local-cue";
      document.body.append(cue);
      vi.spyOn(cue, "getBoundingClientRect").mockReturnValue(
        rect(80, 8, 320, 54),
      );
      try {
        const map = mapStub();
        panPopupIntoView(map, openPopup(map, rect(100, 26, 300, 590)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([0, -44], { animate: true });
      } finally {
        cue.remove();
      }
    });

    it("keeps a popup below the selection's chip, also one too tall for the rest", () => {
      const chip = document.createElement("div");
      chip.id = "selection-chip";
      document.body.append(chip);
      const box = vi.spyOn(chip, "getBoundingClientRect");
      try {
        const map = mapStub();
        box.mockReturnValue(rect(80, 8, 320, 54));
        panPopupIntoView(map, openPopup(map, rect(100, 26, 300, 590)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([0, -44], { animate: true });

        // One that is there but not to be seen, as on a phone held sideways
        chip.style.visibility = "hidden";
        map.panBy.mockClear();
        panPopupIntoView(map, openPopup(map, rect(100, 26, 300, 290)), 16);
        expect(map.panBy).not.toHaveBeenCalled();
        chip.style.visibility = "";

        // Hidden without a selection, and one beside it
        for (const away of [rect(0, 0, 0, 0), rect(400, 8, 600, 54)]) {
          box.mockReturnValue(away);
          map.panBy.mockClear();
          panPopupIntoView(map, openPopup(map, rect(100, 26, 300, 290)), 16);
          expect(map.panBy).not.toHaveBeenCalled();
        }
      } finally {
        chip.remove();
      }
    });

    it.each(["replay-controls", "flight-profile", "cross-section"])(
      "keeps a popup above #%s at the bottom that would cover it",
      (id) => {
        const panel = document.createElement("section");
        panel.id = id;
        document.body.append(panel);
        const box = vi.spyOn(panel, "getBoundingClientRect");
        try {
          const map = mapStub();
          box.mockReturnValue(rect(0, 400, 800, 600));
          panPopupIntoView(map, openPopup(map, rect(100, 200, 300, 460)), 16);
          expect(map.panBy).toHaveBeenLastCalledWith([0, 76], {
            animate: true,
          });

          // One beside it is in nobody's way
          box.mockReturnValue(rect(400, 400, 800, 600));
          map.panBy.mockClear();
          panPopupIntoView(map, openPopup(map, rect(100, 200, 300, 460)), 16);
          expect(map.panBy).not.toHaveBeenCalled();
        } finally {
          panel.remove();
        }
      },
    );

    it("keeps a popup beside the columns of controls, not beside the search's bar", () => {
      const column = (id: string): HTMLElement => {
        const nav = document.createElement("nav");
        nav.id = id;
        nav.className = "control-column";
        document.body.append(nav);
        return nav;
      };
      const left = column("left-buttons");
      const right = column("right-buttons");
      const leftBox = vi.spyOn(left, "getBoundingClientRect");
      vi.spyOn(right, "getBoundingClientRect").mockReturnValue(
        rect(700, 20, 780, 300),
      );
      try {
        const map = mapStub();
        leftBox.mockReturnValue(rect(20, 20, 192, 450));
        panPopupIntoView(map, openPopup(map, rect(100, 60, 400, 280)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([-108, 0], {
          animate: true,
        });
        panPopupIntoView(map, openPopup(map, rect(500, 60, 750, 280)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([66, 0], { animate: true });

        // Below them, and beside the wide bar the left one is without the
        // statistics
        map.panBy.mockClear();
        panPopupIntoView(map, openPopup(map, rect(100, 460, 400, 580)), 16);
        leftBox.mockReturnValue(rect(20, 20, 345, 72));
        panPopupIntoView(map, openPopup(map, rect(100, 60, 400, 280)), 16);
        expect(map.panBy).not.toHaveBeenCalled();
      } finally {
        left.remove();
        right.remove();
      }
    });

    describe("where the pan changes the side the popup hangs on", () => {
      const side = "maplibregl-popup-anchor-";

      /**
       * A popup beside its place that the pan by [-36, 0] hangs under it,
       * where it sticks out again, and every pan after that beside it
       */
      function flippingPopup(map: MapLibreMap & MockMap): MapLibrePopup {
        const popup = openPopup(map, rect(-20, 100, 180, 200));
        const element = popup.getElement();
        element.classList.add(side + "left");
        const pan = ([x]: [number, number]): typeof map => {
          const { lng, lat } = map.getCenter();
          // The mock map draws a degree on 1000 pixels
          map.jumpTo({ center: [lng + x / 1000, lat] });
          return map;
        };
        vi.mocked<(by: [number, number]) => typeof map>(
          map.panBy,
        ).mockImplementation((by) => {
          const under = element.classList.toggle(side + "top");
          element.classList.toggle(side + "left", !under);
          vi.mocked(element.getBoundingClientRect).mockReturnValue(
            under ? rect(-84, 100, 116, 200) : rect(-20, 100, 180, 200),
          );
          return pan(by);
        });
        return popup;
      }

      it("pans once more, and no more than that", () => {
        const map = mapStub();
        panPopupIntoView(map, flippingPopup(map), 16);

        expect(map.panBy.mock.calls).toEqual([
          [[-36, 0], { animate: true }],
          [[-100, 0], { animate: true }],
        ]);
      });

      it("does so at the end of its own pan, not of the resize before", () => {
        const map = mapStub();
        map.isMoving.mockReturnValue(true);
        panPopupIntoView(map, flippingPopup(map), 16);
        map.emit("moveend");
        expect(map.panBy).toHaveBeenCalledOnce();

        map.isMoving.mockReturnValue(false);
        map.emit("moveend");
        expect(map.panBy).toHaveBeenCalledTimes(2);
        expect(map.listenerCount("moveend")).toBe(0);
      });

      it("leaves the map to what stopped the pan on its way", () => {
        const map = mapStub({ center: [8, 50] });
        map.isMoving.mockReturnValue(true);
        panPopupIntoView(map, flippingPopup(map), 16);
        // Another move took the map somewhere else
        map.jumpTo({ center: [20, 40] });
        map.isMoving.mockReturnValue(false);
        map.emit("moveend");

        expect(map.panBy).toHaveBeenCalledOnce();
        expect(map.listenerCount("moveend")).toBe(0);
      });

      it("leaves a popup closed meanwhile alone", () => {
        const map = mapStub();
        map.isMoving.mockReturnValue(true);
        const popup = flippingPopup(map);
        panPopupIntoView(map, popup, 16);
        popup.remove();
        // MapLibre lets go of the element of a popup that closes
        vi.spyOn(popup, "getElement").mockReturnValue(undefined as never);
        map.isMoving.mockReturnValue(false);
        map.emit("moveend");

        expect(map.panBy).toHaveBeenCalledOnce();
      });
    });

    it("does nothing for a closed popup", () => {
      const map = mapStub();
      const popup = openPopup(map, rect(-50, 100, 900, 300));
      popup.remove();

      panPopupIntoView(map, popup, 16);

      expect(map.panBy).not.toHaveBeenCalled();
    });

    it("keeps a popup clear of the status bar and the home indicator where the map fills the screen", () => {
      // Measured afresh, not the zeros of the tests before
      resetSafeArea();
      // The insets of an iPhone's home screen app, held upright
      measureSafeArea({ top: 59, bottom: 34 });
      vi.spyOn(window, "innerHeight", "get").mockReturnValue(600);
      try {
        const map = mapStub();
        // 40 px from the top is under the island: down to 59 + 16
        panPopupIntoView(map, openPopup(map, rect(100, 40, 300, 200)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([0, -35], {
          animate: true,
        });
        // Up from the home indicator: 600 - 34 - 16
        panPopupIntoView(map, openPopup(map, rect(100, 400, 300, 560)), 16);
        expect(map.panBy).toHaveBeenLastCalledWith([0, 10], { animate: true });
      } finally {
        vi.restoreAllMocks();
        resetSafeArea();
      }
    });

    it("still pans a turned map by pixels, which is exact while it is flat", () => {
      const map = mapStub({ bearing: 120 });
      panPopupIntoView(map, openPopup(map, rect(-20, 6, 180, 200)), 16);

      expect(map.panBy).toHaveBeenCalledWith([-36, -10], { animate: true });
      expect(map.panTo).not.toHaveBeenCalled();
    });

    it("moves the popup's place, not the centre, by what sticks out on a tilted map", () => {
      // In the browser a panBy of 200 px brought a popup at the top of a map
      // tilted by 60 degrees down by 44
      const map = mapStub({ center: [8, 50], bearing: 30, pitch: 60 });
      panPopupIntoView(map, openPopup(map, rect(-20, 6, 180, 200)), 16, false);

      expect(map.panBy).not.toHaveBeenCalled();
      expect(map.panTo).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        animate: false,
      });
      // The popup sits on [8, 50], which was in the middle of the map
      const place = map.project([8, 50]);
      // The mock map draws every degree as high, Mercator the northern ones
      // a little higher
      expect(place.x).toBeCloseTo(36, 1);
      expect(place.y).toBeCloseTo(10, 1);
    });

    it("takes a long way on a tilted map in Mercator, where a degree grows towards the pole", () => {
      const map = mapStub({ center: [8, 50], pitch: 60 });
      map.unproject.mockReturnValue(new LngLat(8, 40));
      panPopupIntoView(map, openPopup(map, rect(100, -200, 300, 90)), 16);

      // As far north of 50 on the map as that is of 40
      const [, lat] = map.panTo.mock.lastCall![0] as [number, number];
      expect(lat).toBeLessThan(59);
      expect(mercatorY(lat) - mercatorY(50)).toBeCloseTo(
        mercatorY(50) - mercatorY(40),
        9,
      );
    });

    describe("on a map too low for the popup under its place", () => {
      /** Where the popup sticks out at the bottom, until it is hung over */
      function lowPopup(map: MapLibreMap & MockMap): {
        popup: MapLibrePopup;
        hangOver: () => void;
      } {
        const popup = openPopup(map, rect(100, 200, 300, 700));
        const element = popup.getElement();
        element.classList.add("maplibregl-popup-anchor-top");
        const hangOver = vi.fn(() => {
          element.className = "maplibregl-popup maplibregl-popup-anchor-bottom";
          vi.mocked(element.getBoundingClientRect).mockReturnValue(
            rect(100, -314, 300, 186),
          );
        });
        return { popup, hangOver };
      }

      it("brings the place down under it on a tilted map, away from the horizon", () => {
        const map = mapStub({ center: [8, 50], pitch: 60 });
        const { popup, hangOver } = lowPopup(map);
        panPopupIntoView(map, popup, 16, false, false, false, hangOver);

        expect(hangOver).toHaveBeenCalledOnce();
        expect(map.panTo).toHaveBeenCalledOnce();
        expect(map.project([8, 50]).y).toBeGreaterThan(300);
      });

      it("leaves the popup under it on a flat map", () => {
        const map = mapStub({ center: [8, 50] });
        const { popup, hangOver } = lowPopup(map);
        panPopupIntoView(map, popup, 16, false, false, false, hangOver);

        expect(hangOver).not.toHaveBeenCalled();
        expect(map.panBy).toHaveBeenCalledWith([0, 116], { animate: false });
      });
    });

    it("does the same on a globe", () => {
      const map = mapStub({ center: [8, 50] });
      map.finishStyleLoad();
      map.setProjection({ type: "globe" });
      panPopupIntoView(map, openPopup(map, rect(600, 400, 820, 590)), 16);

      expect(map.panBy).not.toHaveBeenCalled();
      const place = map.project([8, 50]);
      expect(place.x).toBeCloseTo(-36, 3);
      expect(place.y).toBeCloseTo(-6, 3);
    });
  });

  describe("cameraDistanceRatio", () => {
    /** A map 800 px tall, tilted by `pitch` */
    function tilted(pitch: number): MapLibreMap & MockMap {
      const map = mapStub({ center: [10, 50] });
      Object.defineProperty(map.getContainer(), "clientHeight", {
        value: 800,
      });
      map.jumpTo({ pitch });
      return map;
    }

    it("is 1 on a flat map and in the middle of a tilted one", () => {
      expect(cameraDistanceRatio(tilted(0), { lng: 10, lat: 50.3 })).toBe(1);
      expect(cameraDistanceRatio(tilted(60), { lng: 10, lat: 50 })).toBeCloseTo(
        1,
        9,
      );
    });

    it("grows towards the top of a tilted map, and is Infinity past its horizon", () => {
      const map = tilted(60);
      const near = cameraDistanceRatio(map, { lng: 10, lat: 49.9 });
      const far = cameraDistanceRatio(map, { lng: 10, lat: 50.2 });

      expect(near).toBeLessThan(1);
      expect(far).toBeGreaterThan(1);
      // The ray to a place drawn y pixels over the middle leaves the camera
      // atan(y / focal) above the middle's, which meets the ground at 60°
      const focal = 400 / Math.tan((36.87 * Math.PI) / 360);
      const y = -map.project([10, 50.2]).y;
      const angle = Math.PI / 3 + Math.atan(y / focal);
      expect(far).toBeCloseTo(Math.cos(Math.PI / 3) / Math.cos(angle), 6);
      expect(cameraDistanceRatio(map, { lng: 10, lat: 60 })).toBe(Infinity);
    });
  });

  describe("isBehindGlobe", () => {
    function globe(): MapLibreMap & MockMap {
      const map = mapStub({ center: [10, 50] });
      map.finishStyleLoad();
      map.setProjection({ type: "globe" });
      return map;
    }

    it("is never true on a flat map, however far away the place is", () => {
      const map = mapStub({ center: [10, 50] });

      expect(isBehindGlobe(map, { lng: -170, lat: -50 })).toBe(false);
      // No projection means Mercator, and costs no look at the map
      expect(map.project).not.toHaveBeenCalled();
    });

    it("asks nothing of a map without its WebGL context", () => {
      // MapLibre throws, having no style to ask for the projection
      const map = globe();
      followContextLoss(map);
      map.emit("webglcontextlost");
      map.getProjection.mockClear();

      expect(isBehindGlobe(map, { lng: -170, lat: 50 })).toBe(false);
      expect(map.getProjection).not.toHaveBeenCalled();
    });

    it("tells the near side of a globe from the far side", () => {
      const map = globe();

      expect(isBehindGlobe(map, { lng: 10, lat: 50 })).toBe(false);
      expect(isBehindGlobe(map, { lng: 95, lat: 20 })).toBe(false);
      expect(isBehindGlobe(map, { lng: -75, lat: 20 })).toBe(false);
      expect(isBehindGlobe(map, { lng: 105, lat: 20 })).toBe(true);
      expect(isBehindGlobe(map, { lng: -170, lat: 50 })).toBe(true);
    });

    it("follows the globe as it turns", () => {
      const map = globe();
      expect(isBehindGlobe(map, { lng: -170, lat: 50 })).toBe(true);

      map.jumpTo({ center: [-150, 50] });

      expect(isBehindGlobe(map, { lng: -170, lat: 50 })).toBe(false);
      expect(isBehindGlobe(map, { lng: 10, lat: 50 })).toBe(true);
    });

    it("takes a place across the antimeridian for the near one it is", () => {
      const map = globe();
      map.jumpTo({ center: [175, 0] });

      expect(isBehindGlobe(map, { lng: -175, lat: 0 })).toBe(false);
    });
  });

  describe("closeWhenBehindGlobe", () => {
    function globeWithPopup(): {
      map: MapLibreMap & MockMap;
      popup: MockPopup;
    } {
      const map = mapStub({ center: [10, 50] });
      map.finishStyleLoad();
      map.setProjection({ type: "globe" });
      const popup = new MockPopup();
      closeWhenBehindGlobe(map, popup as unknown as MapLibrePopup);
      popup.setLngLat([10, 50]).addTo(map);
      return { map, popup };
    }

    it("leaves the popup open while its place is on the near side", () => {
      const { map, popup } = globeWithPopup();

      map.jumpTo({ center: [60, 40] });
      map.emit("move");

      expect(popup.isOpen()).toBe(true);
    });

    it("closes the popup once the globe has turned its place away", () => {
      const { map, popup } = globeWithPopup();

      map.jumpTo({ center: [-160, 40] });
      map.emit("move");

      expect(popup.isOpen()).toBe(false);
    });

    it("listens to the map only while the popup is open", () => {
      const { map, popup } = globeWithPopup();
      expect(map.listenerCount("move")).toBe(1);

      popup.remove();
      expect(map.listenerCount("move")).toBe(0);

      popup.addTo(map);
      expect(map.listenerCount("move")).toBe(1);
    });
  });

  describe("isOnMarker", () => {
    it("tells an event aimed at a marker, or inside one, from the rest", () => {
      const container = document.createElement("div");
      const canvas = document.createElement("canvas");
      const marker = document.createElement("button");
      marker.className = "maplibregl-marker airport-marker";
      const label = document.createElement("span");
      marker.append(label);
      container.append(canvas, marker);
      const aimedAt = (target: Element): { originalEvent: Event } => {
        const originalEvent = new Event("click", { bubbles: true });
        target.dispatchEvent(originalEvent);
        return { originalEvent };
      };

      expect(isOnMarker(aimedAt(marker))).toBe(true);
      expect(isOnMarker(aimedAt(label))).toBe(true);
      expect(isOnMarker(aimedAt(canvas))).toBe(false);
      // An event the app made up carries none
      expect(isOnMarker({})).toBe(false);
    });
  });

  describe("isPageEscape", () => {
    it("leaves an Escape to a popup, what else it is told of, and whoever took it", () => {
      document.body.innerHTML =
        '<div class="maplibregl-popup"><button id="in-popup"></button></div>' +
        '<div class="maplibregl-marker" id="marker"></div>' +
        '<select id="speed"></select><button id="plain"></button>';
      const escape = (id: string, key = "Escape"): KeyboardEvent => {
        let seen!: KeyboardEvent;
        const target = document.getElementById(id)!;
        target.addEventListener("keydown", (e) => (seen = e), { once: true });
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
        return seen;
      };

      expect(isPageEscape(escape("plain"))).toBe(true);
      expect(isPageEscape(escape("plain", "Enter"))).toBe(false);
      expect(isPageEscape(escape("in-popup"))).toBe(false);
      // A marker that closed no popup did not prevent it: it is the page's
      expect(isPageEscape(escape("marker"))).toBe(true);
      expect(isPageEscape(escape("speed"))).toBe(true);
      expect(isPageEscape(escape("speed"), ",#speed")).toBe(false);
      const taken = escape("plain");
      taken.preventDefault();
      expect(isPageEscape(taken)).toBe(false);
      document.body.innerHTML = "";
    });

    it("leaves an Escape in a text field or a select to the field with FIELDS", () => {
      document.body.innerHTML =
        '<input type="search" id="search"><input type="text" id="text">' +
        '<textarea id="area"></textarea><select id="speed"></select>' +
        '<div contenteditable="true" id="edit"></div>' +
        '<input type="range" id="slider"><input type="checkbox" id="box">';
      const escape = (id: string): KeyboardEvent => {
        const event = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        });
        document.getElementById(id)!.dispatchEvent(event);
        return event;
      };

      for (const id of ["search", "text", "area", "speed", "edit"]) {
        expect(isPageEscape(escape(id))).toBe(true);
        expect(isPageEscape(escape(id), FIELDS)).toBe(false);
      }
      expect(isPageEscape(escape("slider"), FIELDS)).toBe(true);
      expect(isPageEscape(escape("box"), FIELDS)).toBe(true);
      document.body.innerHTML = "";
    });
  });

  describe("createActivationFilter", () => {
    /** A click as the browser reports it, at a time in milliseconds */
    function click(detail: number, timeStamp: number): MouseEvent {
      return { detail, timeStamp } as MouseEvent;
    }

    it("takes clicks further apart than a double tap", () => {
      const isActivation = createActivationFilter();
      expect(isActivation(click(1, 1000))).toBe(true);
      expect(isActivation(click(1, 1000 + DOUBLE_TAP_MS))).toBe(true);
    });

    it("drops the later clicks of a burst the browser counts", () => {
      const isActivation = createActivationFilter();
      expect(isActivation(click(1, 1000))).toBe(true);
      expect(isActivation(click(2, 1000 + DOUBLE_TAP_MS))).toBe(false);
    });

    it("drops a second tap that WebKit reports as a single click", () => {
      const isActivation = createActivationFilter();
      expect(isActivation(click(1, 1000))).toBe(true);
      expect(isActivation(click(1, 1100))).toBe(false);
      // Each tap of the burst moves its end
      expect(isActivation(click(1, 1100 + DOUBLE_TAP_MS - 1))).toBe(false);
    });

    it("always takes a key, which reports no clicks", () => {
      const isActivation = createActivationFilter();
      expect(isActivation(click(1, 1000))).toBe(true);
      expect(isActivation(click(0, 1001))).toBe(true);
      expect(isActivation(click(0, 1002))).toBe(true);
    });
  });

  describe("keepMarkerTapsFromZoom", () => {
    function mapWithMarker(): {
      map: MapLibreMap & MockMap;
      onMarker: (
        type: string,
        fingersLeft?: number,
      ) => { originalEvent: Event };
      onCanvas: (
        type: string,
        fingersLeft?: number,
      ) => { originalEvent: Event };
    } {
      const map = mapStub();
      const marker = document.createElement("button");
      marker.className = "maplibregl-marker";
      map.getCanvasContainer().append(marker);
      const aimedAt =
        (target: Element) =>
        (type: string, fingersLeft = 0): { originalEvent: Event } => {
          const originalEvent = Object.assign(
            new Event(type, { bubbles: true }),
            { touches: new Array<object>(fingersLeft).fill({}) },
          );
          target.dispatchEvent(originalEvent);
          return { originalEvent };
        };
      return {
        map,
        onMarker: aimedAt(marker),
        onCanvas: aimedAt(map.getCanvas()),
      };
    }

    it("prevents the zoom of a double click on a marker only", () => {
      const { map, onMarker, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      const preventDefault = vi.fn();

      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();

      map.emit("dblclick", { ...onMarker("dblclick"), preventDefault });
      expect(preventDefault).toHaveBeenCalledTimes(1);
    });

    it("switches the tap zoom off for the length of a touch on a marker", () => {
      const { map, onMarker, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);

      map.emit("touchstart", onCanvas("touchstart"));
      expect(map.doubleClickZoom.isEnabled()).toBe(true);
      map.emit("touchend", onCanvas("touchend"));
      expect(map.doubleClickZoom.enable).not.toHaveBeenCalled();

      map.emit("touchstart", onMarker("touchstart"));
      expect(map.doubleClickZoom.isEnabled()).toBe(false);
      // The pan is not touched: a drag that starts on a marker moves the map
      expect(map.dragPan.disable).not.toHaveBeenCalled();

      // A second finger that lifts leaves the one on the marker down, and
      // the recogniser stays out of the rest of the gesture
      map.emit("touchend", onCanvas("touchend", 1));
      expect(map.doubleClickZoom.isEnabled()).toBe(false);

      map.emit("touchend", onMarker("touchend"));
      expect(map.doubleClickZoom.isEnabled()).toBe(true);
    });

    it("keeps the second tap of a double tap off the map from zooming", () => {
      const { map, onMarker, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      const at = (timeStamp: number) => (event: { originalEvent: Event }) => {
        Object.defineProperty(event.originalEvent, "timeStamp", {
          value: timeStamp,
        });
        return event;
      };
      map.emit("touchstart", at(1000)(onMarker("touchstart")));
      map.emit("touchend", at(1050)(onMarker("touchend")));
      expect(map.doubleClickZoom.isEnabled()).toBe(true);

      // The popup's pan carried the marker off: the second tap is beside it
      map.emit(
        "touchstart",
        at(1000 + DOUBLE_TAP_MS - 1)(onCanvas("touchstart")),
      );
      expect(map.doubleClickZoom.isEnabled()).toBe(false);
      // Its dblclick, which a busy page hands over seconds later
      const preventDefault = vi.fn();
      map.emit("dblclick", {
        ...at(9000)(onCanvas("dblclick")),
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledOnce();
      map.emit("touchend", at(1000 + DOUBLE_TAP_MS)(onCanvas("touchend")));
      expect(map.doubleClickZoom.isEnabled()).toBe(true);

      // A tap of its own zooms as ever, and so does its dblclick
      map.emit("touchstart", at(1000 + DOUBLE_TAP_MS)(onCanvas("touchstart")));
      expect(map.doubleClickZoom.isEnabled()).toBe(true);
      map.emit("dblclick", {
        ...at(9500)(onCanvas("dblclick")),
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledOnce();
    });

    /** A press of `pointerType` on `target`, and the mousedown it hands on */
    function press(
      map: MapLibreMap & MockMap,
      target: Element,
      pointerType: string,
      detail: number,
    ): void {
      target.dispatchEvent(
        Object.assign(new Event("pointerdown", { bubbles: true }), {
          pointerType,
        }),
      );
      const originalEvent = Object.assign(
        new Event("mousedown", { bubbles: true }),
        { detail },
      );
      target.dispatchEvent(originalEvent);
      map.emit("mousedown", { originalEvent });
    }

    it("keeps the second click of a mouse's double click off the map from zooming", () => {
      const { map, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      const marker = map.getCanvasContainer().querySelector("button")!;
      const preventDefault = vi.fn();

      // The popup of the first click panned the marker from under the second
      press(map, marker, "mouse", 1);
      press(map, map.getCanvas(), "mouse", 2);
      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();

      // A double click of its own on the map zooms
      press(map, map.getCanvas(), "mouse", 1);
      press(map, map.getCanvas(), "mouse", 2);
      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    });

    it("lets a mouse's double click zoom after a touch on a marker", () => {
      const { map, onMarker, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      map.emit("touchstart", onMarker("touchstart"));
      map.emit("touchend", onMarker("touchend"));
      const preventDefault = vi.fn();

      press(map, map.getCanvas(), "mouse", 1);
      press(map, map.getCanvas(), "mouse", 2);
      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });

      expect(preventDefault).not.toHaveBeenCalled();
    });

    it("goes by a pen's press as by a mouse's", () => {
      const { map, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      const marker = map.getCanvasContainer().querySelector("button")!;
      const preventDefault = vi.fn();
      // A mouse's click on a marker, then a pen's double click on the map
      press(map, marker, "mouse", 1);
      press(map, map.getCanvas(), "pen", 1);
      press(map, map.getCanvas(), "pen", 2);
      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();

      // And a pen's double click whose popup panned the marker away
      press(map, marker, "pen", 1);
      press(map, map.getCanvas(), "pen", 2);
      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    });

    it("goes by the touch, not the mousedown a tap hands over after it", () => {
      const { map, onMarker, onCanvas } = mapWithMarker();
      keepMarkerTapsFromZoom(map);
      const marker = map.getCanvasContainer().querySelector("button")!;
      map.emit("touchstart", onMarker("touchstart"));
      map.emit("touchend", onMarker("touchend"));
      press(map, marker, "touch", 1);
      // The second tap, off the marker, with the detail WebKit gives a tap
      map.emit("touchstart", onCanvas("touchstart"));
      map.emit("touchend", onCanvas("touchend"));
      press(map, map.getCanvas(), "touch", 1);
      const preventDefault = vi.fn();

      map.emit("dblclick", { ...onCanvas("dblclick"), preventDefault });

      expect(preventDefault).toHaveBeenCalledOnce();
    });

    it("leaves a zoom that was switched off by someone else off", () => {
      const { map, onMarker } = mapWithMarker();
      map.doubleClickZoom.disable();
      keepMarkerTapsFromZoom(map);

      map.emit("touchstart", onMarker("touchstart"));
      map.emit("touchcancel", onMarker("touchcancel"));

      expect(map.doubleClickZoom.isEnabled()).toBe(false);
    });

    it("takes everything back, a zoom it had switched off included", () => {
      const { map, onMarker } = mapWithMarker();
      const release = keepMarkerTapsFromZoom(map);
      map.emit("touchstart", onMarker("touchstart"));

      release();

      expect(map.doubleClickZoom.isEnabled()).toBe(true);
      for (const type of [
        "mousedown",
        "dblclick",
        "touchstart",
        "touchend",
        "touchcancel",
      ]) {
        expect(map.listenerCount(type)).toBe(0);
      }
    });
  });

  describe("cssVar", () => {
    it("reads a token of the root element, trimmed", () => {
      document.documentElement.style.setProperty("--color-test", "  #123456 ");

      expect(cssVar("--color-test")).toBe("#123456");
    });

    it("is empty for a token that is not set", () => {
      expect(cssVar("--color-unset")).toBe("");
    });
  });

  describe("withoutValidation", () => {
    /**
     * A map whose style records what it is given, with its methods on its
     * prototype like MapLibre's
     */
    const styled = () => {
      const added = { layers: vi.fn(), sources: vi.fn() };
      class Style {
        addLayer(...args: unknown[]): this {
          added.layers(this, ...args);
          return this;
        }
        addSource(...args: unknown[]): void {
          added.sources(this, ...args);
        }
      }
      const style = new Style();
      return { added, style, map: { style } as unknown as MapLibreMap };
    };

    it("adds layers and sources without validating them, for as long as it runs", () => {
      const { added, style, map } = styled();
      const layer = { id: "a", type: "background" } as const;

      const result = withoutValidation(map, () => {
        // Through the style, as `Map.addLayer` and a style's difference do
        map.style.addLayer(layer, "b");
        map.style.addSource("s", { type: "geojson", data: "s.json" }, {});
        return 42;
      });

      expect(result).toBe(42);
      expect(added.layers).toHaveBeenCalledWith(style, layer, "b", {
        validate: false,
      });
      expect(added.sources).toHaveBeenCalledWith(
        style,
        "s",
        { type: "geojson", data: "s.json" },
        { validate: false },
      );
      // And validating again afterwards, with the style's own methods
      expect(Object.hasOwn(style, "addLayer")).toBe(false);
      expect(Object.hasOwn(style, "addSource")).toBe(false);
      map.style.addLayer(layer, "b");
      expect(added.layers).toHaveBeenLastCalledWith(style, layer, "b");
    });

    it("validates again after a throw", () => {
      const { style, map } = styled();

      expect(() =>
        withoutValidation(map, () => {
          throw new Error("refused");
        }),
      ).toThrow("refused");
      expect(Object.hasOwn(style, "addLayer")).toBe(false);
    });

    it("runs on a map without a style", () => {
      expect(withoutValidation({} as MapLibreMap, () => "ran")).toBe("ran");
    });
  });

  describe("endRailSlide", () => {
    it("brings the map and the column to where the slide ends", () => {
      const container = document.createElement("div");
      const column = document.createElement("div");
      column.id = "left-buttons";
      document.body.append(container, column);
      // The transitions go on once the class of the slide is gone
      const finish = vi.fn();
      for (const element of [container, column])
        element.getAnimations = () => [{ finish } as unknown as Animation];
      const resize = vi.fn(() => {
        expect(document.body.classList).not.toContain("rail-sliding");
        expect(finish).toHaveBeenCalledTimes(2);
      });
      document.body.classList.add("stats-open");
      slideMapBesideRail(container, false, true);
      expect(document.body.classList).toContain("rail-sliding");

      endRailSlide({
        getContainer: () => container,
        resize,
      } as unknown as MapLibreMap);

      expect(resize).toHaveBeenCalledTimes(1);
      container.remove();
      column.remove();
    });
  });

  describe("slideMapBesideRail", () => {
    let container: HTMLElement;
    const classes = () => [...document.body.classList].sort();
    const transitionEnd = (target: HTMLElement, propertyName: string) => {
      const event = new Event("transitionend", { bubbles: true });
      Object.assign(event, { propertyName });
      target.dispatchEvent(event);
    };

    beforeEach(() => {
      vi.useFakeTimers();
      container = document.createElement("div");
      document.body.appendChild(container);
    });

    afterEach(() => {
      vi.useRealTimers();
      container.remove();
      document.body.className = "";
    });

    it("slides the map at its whole width until the rail has opened", () => {
      slideMapBesideRail(container, true, true);

      expect(classes()).toEqual(["rail-sliding", "stats-open"]);
      // A transition of something inside the map is not the slide's
      const child = document.createElement("span");
      container.appendChild(child);
      transitionEnd(child, "transform");
      transitionEnd(container, "left");
      expect(classes()).toContain("rail-sliding");

      transitionEnd(container, "transform");
      expect(classes()).toEqual(["stats-open"]);
    });

    it("starts a closing slide where the open rail left the map", () => {
      document.body.classList.add("stats-open");
      const seen: string[][] = [];
      const read = vi
        .spyOn(window, "getComputedStyle")
        .mockImplementation(() => {
          seen.push(classes());
          return {} as CSSStyleDeclaration;
        });

      slideMapBesideRail(container, false, true);

      // Read once in the start position, then sliding back
      expect(seen).toEqual([["rail-leaving"]]);
      expect(classes()).toEqual(["rail-sliding"]);
      read.mockRestore();
      // No transition to end it: the phone's sheet does not move the map
      vi.advanceTimersByTime(350);
      expect(classes()).toEqual([]);
    });

    it("ends a slide under way when the rail turns back", () => {
      slideMapBesideRail(container, true, true);
      slideMapBesideRail(container, false, true);
      vi.advanceTimersByTime(349);
      expect(classes()).toEqual(["rail-sliding"]);

      vi.advanceTimersByTime(1);
      expect(classes()).toEqual([]);
    });

    it("only switches the rail without an animation or a map", () => {
      slideMapBesideRail(container, true, false);
      expect(classes()).toEqual(["stats-open"]);

      slideMapBesideRail(null, false, true);
      expect(classes()).toEqual([]);
    });
  });
});

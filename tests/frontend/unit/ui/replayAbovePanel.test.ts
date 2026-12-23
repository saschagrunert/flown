/**
 * What the replay's camera shows above its panel, which covers the lower
 * half of a phone: the follow, auto-zoom and the view as a phone is turned
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Point } from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { ReplayManager } from "../../../../flown/frontend/ui/replayManager";
import { VisibleMap } from "../../../../flown/frontend/ui/visibleMap";
import * as motion from "../../../../flown/frontend/utils/motion";
import {
  createReplayManager,
  createReplayMockApp,
  mockAnimationFrame,
  mountReplayDom,
  panelAt,
  unmountReplayDom,
  type MockApp,
} from "./replayTestSetup";

/** The map is 800 x 600 px, and the panel covers the lower half of it */
const PANEL_TOP = 300;

describe("The replay above its panel", () => {
  let replayManager: ReplayManager;
  let mockApp: MockApp;

  beforeEach(() => {
    vi.useFakeTimers();
    mountReplayDom();
    mockAnimationFrame();
    mockApp = createReplayMockApp();
    const map = mockApp.map!;
    // The fake has the middle of the map at the origin of its pixels, and
    // the follow measures the airplane against the edges of the map
    const project = map.project.getMockImplementation()!;
    const unproject = map.unproject.getMockImplementation()!;
    map.project.mockImplementation((lngLat) => {
      const { x, y } = project(lngLat);
      return new Point(x + 400, y + 300);
    });
    map.unproject.mockImplementation((point) => {
      const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
      return unproject([x - 400, y - 300]);
    });
    replayManager = createReplayManager(mockApp);
    mockApp.selectedPathIds = new Set([1]);
    panelAt(PANEL_TOP);
  });

  afterEach(() => {
    replayManager.destroy();
    unmountReplayDom();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Where the airplane is on the map, in pixels */
  function airplaneAt(): { x: number; y: number } {
    const [lat, lng] = replayManager.state.airplaneMarker!.position();
    return mockApp.map!.project([lng, lat]);
  }

  /** Move the map so the airplane is `y` pixels down it, in the middle */
  function putAirplaneAt(y: number): void {
    const [lat, lng] = replayManager.state.airplaneMarker!.position();
    const map = mockApp.map!;
    map.jumpTo({ center: [lng, lat] });
    const { lng: x, lat: centre } = map.unproject([400, 600 - y]);
    map.jumpTo({ center: [x, centre] });
    expect(airplaneAt().y).toBeCloseTo(y);
  }

  const offsets = (): unknown[] =>
    mockApp.map!.easeTo.mock.calls.map(
      ([options]) => (options as { offset?: unknown }).offset,
    );

  it("takes auto-zoom to the middle of the map above the panel", () => {
    const map = mockApp.map!;
    // As the replay opens with it on, when the panel has only just shown
    replayManager.state.autoZoom = true;
    replayManager.toggleReplay();
    // As it is switched on
    replayManager.toggleAutoZoom();
    replayManager.toggleAutoZoom();
    // As a finished replay starts again
    replayManager.state.currentTime = replayManager.state.maxTime;
    replayManager.playReplay();
    expect(offsets()).toEqual([
      [0, -150],
      [0, -150],
      [0, -150],
    ]);

    // As it zooms out
    map.easeTo.mockClear();
    putAirplaneAt(-10);
    vi.advanceTimersByTime(32);
    expect(offsets()[0]).toEqual([0, -150]);
  });

  it("leaves the fitted flight alone as the airplane flies off from its edge", () => {
    replayManager.toggleReplay();
    const map = mockApp.map!;
    // The fake's fit does not zoom: the airplane is put where the padding of
    // a flight that fills the width leaves its start
    const { left } = (
      map.fitBounds.mock.calls.at(-1)![1] as { padding: { left: number } }
    ).padding;
    const [lat, lng] = replayManager.state.airplaneMarker!.position();
    map.jumpTo({ center: [lng + (400 - left) / 1000, lat - 0.15] });
    expect(airplaneAt().x).toBeCloseTo(left);
    const { lng: centre } = map.getCenter();

    replayManager.playReplay();
    vi.advanceTimersByTime(500);

    expect(replayManager.state.playing).toBe(true);
    expect(map.getCenter().lng).toBe(centre);
  });

  it("aims no further up than half way to the horizon of a tilted map", () => {
    replayManager.toggleReplay();
    mockApp.map!.jumpTo({ pitch: 85 });
    replayManager.toggleAutoZoom();
    // Five degrees above the middle, seen from 900 px
    const horizon = 900 * Math.tan((5 * Math.PI) / 180);
    expect((offsets()[0] as number[])[1]).toBeCloseTo(-horizon / 2, 1);
  });

  it("gives the view back from a chase with the airplane above the panel", () => {
    replayManager.toggleReplay();
    replayManager.toggleChase();
    vi.advanceTimersByTime(100);
    replayManager.toggleChase();
    expect(offsets()).toEqual([[0, -150]]);
  });

  it("jumps to the airplane above the panel as the slider is dragged", () => {
    replayManager.toggleReplay();
    // On the map, but under the panel
    putAirplaneAt(450);

    replayManager.seekReplay("1");

    expect(airplaneAt().x).toBeCloseTo(400, 0);
    expect(airplaneAt().y).toBeCloseTo(150, 0);
  });

  it("keeps an airplane that flies down the screen above the panel", () => {
    replayManager.toggleReplay();
    // South up: the flight north-east runs down the screen
    mockApp.map!.jumpTo({ bearing: 180 });
    putAirplaneAt(150);

    replayManager.playReplay();
    let lowest = 0;
    for (let frame = 0; frame < 120; frame++) {
      vi.advanceTimersByTime(16);
      lowest = Math.max(lowest, airplaneAt().y);
    }

    expect(replayManager.state.playing).toBe(true);
    // Down to the margin of the visible part, and never past half of it
    expect(lowest).toBeGreaterThan(200);
    expect(lowest).toBeLessThanOrEqual(PANEL_TOP - 15 + 1e-6);
  });

  it("brings an airplane it finds under the panel out in an ease, not in one frame", () => {
    replayManager.toggleReplay();
    putAirplaneAt(500);

    replayManager.playReplay();
    vi.advanceTimersByTime(32);
    expect(airplaneAt().y).toBeGreaterThan(400);
    vi.advanceTimersByTime(600);
    expect(airplaneAt().y).toBeLessThan(PANEL_TOP);
  });

  describe("as a phone is turned", () => {
    /** The map as wide and as high as the phone is now */
    function turnTo(width: number, height: number, panelTop: number): void {
      const container = mockApp.map!.getContainer();
      Object.defineProperty(container, "clientWidth", { value: width });
      Object.defineProperty(container, "clientHeight", { value: height });
      panelAt(panelTop);
      mockApp.map!.emit("resize");
      vi.advanceTimersByTime(16);
    }

    /** The fit to the whole flight has ended, which the fake does not say */
    function arrive(): void {
      vi.advanceTimersByTime(2000);
      mockApp.map!.emit("moveend");
    }

    /** Fly to the end of the flight in the chase view, from a turned map */
    function finishChase(): void {
      const map = mockApp.map!;
      replayManager.toggleReplay();
      arrive();
      map.jumpTo({ bearing: 20, pitch: 10 });
      replayManager.toggleChase();
      vi.advanceTimersByTime(1000);
      replayManager.state.currentTime = replayManager.state.maxTime - 1e-3;
      map.fitBounds.mockClear();
      replayManager.playReplay();
      vi.advanceTimersByTime(48);
      expect(map.fitBounds).toHaveBeenCalledOnce();
      expect(map.fitBounds.mock.calls[0]![1]).toMatchObject({
        bearing: 20,
        pitch: 10,
        animate: true,
      });
      map.fitBounds.mockClear();
      // Under way, turning and tilting the map, as MapLibre says it
      map.isMoving.mockReturnValue(true);
      map.emit("movestart");
      map.emit("rotatestart");
      map.emit("pitchstart");
      map.jumpTo({ bearing: 80, pitch: 45 });
      map.jumpTo.mockClear();
    }

    it("shows the whole flight again where it did", () => {
      replayManager.toggleReplay();
      arrive();
      const { fitBounds } = mockApp.map!;
      fitBounds.mockClear();

      // The resize the replay asks for itself changes nothing
      mockApp.map!.emit("resize");
      vi.advanceTimersByTime(16);
      expect(fitBounds).not.toHaveBeenCalled();

      turnTo(600, 320, 160);
      expect(fitBounds).toHaveBeenCalledOnce();
      expect(fitBounds.mock.calls[0]![1]).toMatchObject({
        padding: { bottom: 160 + 20 },
        animate: false,
      });
    });

    it("goes on to the view from before a chase, turned on the way back to it", () => {
      finishChase();

      turnTo(600, 320, 160);

      const { fitBounds } = mockApp.map!;
      expect(fitBounds).toHaveBeenCalledOnce();
      expect(fitBounds.mock.calls[0]![1]).toMatchObject({
        padding: { bottom: 160 + 20 },
        // Where the fit was going, not where it had come to
        bearing: 20,
        pitch: 10,
        animate: false,
      });
    });

    it("leaves the way back from a chase to a hand on the map", () => {
      finishChase();
      const map = mockApp.map!;
      map.getCanvasContainer().dispatchEvent(new Event("mousedown"));

      turnTo(600, 320, 160);

      expect(map.fitBounds).not.toHaveBeenCalled();
    });

    it("leaves alone a compass pressed on the way back from a chase", () => {
      finishChase();
      const map = mockApp.map!;
      // Its ease ends the fit and turns the map in its place
      map.emit("moveend");
      map.emit("movestart");
      map.emit("rotatestart");

      turnTo(600, 320, 160);

      expect(map.fitBounds).not.toHaveBeenCalled();
    });

    it("leaves a view alone the user moved the map to on the way to the flight", () => {
      replayManager.toggleReplay();
      const map = mockApp.map!;
      // Dragged and let go within the second the fit would have taken
      map.emit("moveend");
      map.jumpTo({ center: [16.5, 48.5] });
      map.fitBounds.mockClear();

      turnTo(600, 320, 160);

      expect(map.fitBounds).not.toHaveBeenCalled();
    });

    it("leaves the user's own view alone", () => {
      replayManager.toggleReplay();
      arrive();
      const map = mockApp.map!;
      map.jumpTo({ center: [16.5, 48.5] });
      map.fitBounds.mockClear();
      map.jumpTo.mockClear();

      turnTo(600, 320, 160);

      expect(map.fitBounds).not.toHaveBeenCalled();
      expect(map.jumpTo).not.toHaveBeenCalled();
    });

    it("keeps the airplane of a paused replay in the view with auto-zoom", () => {
      vi.spyOn(motion, "prefersReducedMotion").mockReturnValue(true);
      replayManager.state.autoZoom = true;
      replayManager.toggleReplay();
      // What the taller map showed in the middle above the panel is at the
      // top edge of the lower one
      const map = mockApp.map!;
      putAirplaneAt(5);

      turnTo(800, 320, 200);

      expect(map.fitBounds).not.toHaveBeenCalled();
      // The fake's own middle stays where it was, at 300
      expect(airplaneAt().y).toBeCloseTo(300 - 60, 0);
    });

    it("does nothing once the replay has closed", () => {
      replayManager.toggleReplay();
      replayManager.toggleReplay();
      mockApp.map!.fitBounds.mockClear();

      turnTo(600, 320, 160);

      expect(mockApp.map!.fitBounds).not.toHaveBeenCalled();
    });
  });

  it("counts the whole map where the panel leaves next to none of it", () => {
    const visible = new VisibleMap(mockApp.map as unknown as MapLibreMap);
    document.getElementById("replay-controls")!.style.display = "block";
    panelAt(63);
    expect(visible.height()).toBe(600);
    panelAt(64);
    // Measured again only once it is told to
    expect(visible.height()).toBe(600);
    visible.forget();
    expect(visible.height()).toBe(64);
    visible.stop();
  });
});

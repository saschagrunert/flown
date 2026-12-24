/**
 * The zoom of a phone's page: the map's gestures while it is pinched larger
 * and the limit an iPhone gets (followPageZoom and holdPageScale in
 * ui/appChrome.ts)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  followPageZoom,
  holdPageScale,
} from "../../../../flown/frontend/ui/appChrome";
import { Map as MockMap } from "../../../mocks/maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

let viewport: EventTarget & { scale: number };
let controller: AbortController;
let map: MockMap;

/** Whether the map pinches, tilts and pans */
const gestures = (): unknown[] => [
  map.touchZoomRotate.isEnabled(),
  map.touchPitch.isEnabled(),
  map.dragPan.isEnabled(),
];

function zoomPage(scale: number): void {
  viewport.scale = scale;
  viewport.dispatchEvent(new Event("resize"));
}

/** Follow the page's zoom on a device with this pointer */
function follow(pointer: "coarse" | "fine"): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === `(pointer: ${pointer})`,
  }));
  followPageZoom(map as unknown as MapLibreMap, controller.signal);
}

beforeEach(() => {
  viewport = Object.assign(new EventTarget(), { scale: 1 });
  vi.stubGlobal("visualViewport", viewport);
  controller = new AbortController();
  map = new MockMap({ container: document.createElement("div") });
});

afterEach(() => {
  controller.abort();
  vi.unstubAllGlobals();
  document.body.className = "";
});

describe("followPageZoom", () => {
  it("leaves the map's pinch and drag to the browser until the page is back", () => {
    follow("coarse");
    zoomPage(2);
    expect(gestures()).toEqual([false, false, false]);
    zoomPage(1.5);
    expect(gestures()).toEqual([false, false, false]);
    zoomPage(1.004);
    expect(gestures()).toEqual([true, true, true]);
  });

  it("leaves a drag alone that something else switched off", () => {
    follow("coarse");
    // A cross-section is being drawn as the browser's toolbar goes
    map.dragPan.disable();
    zoomPage(1);
    expect(map.dragPan.isEnabled()).toBe(false);
  });

  it("keeps the drag off after the zoom while a cross-section is drawn", () => {
    follow("coarse");
    map.dragPan.disable();
    map.getContainer().classList.add("is-drawing-section");
    zoomPage(2);
    expect(gestures()).toEqual([false, false, false]);
    zoomPage(1);
    // The pinch and the tilt are the map's while a line is drawn
    expect(gestures()).toEqual([true, true, false]);
  });

  it("keeps the map's gestures for a trackpad, and once it has stopped", () => {
    follow("fine");
    zoomPage(2);
    expect(gestures()).toEqual([true, true, true]);
    controller.abort();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    zoomPage(3);
    expect(gestures()).toEqual([true, true, true]);
  });
});

describe("holdPageScale", () => {
  const PAGE = "width=device-width, initial-scale=1.0, viewport-fit=cover";
  const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15";
  const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 7) AppleWebKit/537.36";
  let meta: HTMLMetaElement;

  beforeEach(() => {
    meta = document.createElement("meta");
    meta.name = "viewport";
    meta.content = PAGE;
    document.head.append(meta);
  });

  afterEach(() => meta.remove());

  it("limits the page's scale on an iPhone, once", () => {
    vi.stubGlobal("navigator", { userAgent: IPHONE, maxTouchPoints: 5 });
    holdPageScale();
    holdPageScale();
    expect(meta.content).toBe(`${PAGE}, maximum-scale=1`);
  });

  it("sets no limit in the app on the home screen", () => {
    vi.stubGlobal("navigator", { userAgent: IPHONE, maxTouchPoints: 5 });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(display-mode: standalone)",
    }));
    holdPageScale();
    expect(meta.content).toBe(PAGE);
  });

  it("leaves it to the pinch of other phones, which a limit would hold", () => {
    vi.stubGlobal("navigator", { userAgent: ANDROID, maxTouchPoints: 5 });
    holdPageScale();
    expect(meta.content).toBe(PAGE);
  });
});

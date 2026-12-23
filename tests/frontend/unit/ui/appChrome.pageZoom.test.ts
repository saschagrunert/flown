/**
 * The map's gestures while a phone's page is pinched larger
 * (followPageZoom in ui/appChrome.ts)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followPageZoom } from "../../../../flown/frontend/ui/appChrome";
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

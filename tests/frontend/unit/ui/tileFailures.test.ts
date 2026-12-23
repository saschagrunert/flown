/**
 * What is said when the tiles of Satellite, Aviation or the relief never
 * come (ui/tileFailures.ts)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  FAILURES_TO_SAY,
  followTileFailures,
} from "../../../../flown/frontend/ui/tileFailures";
import { asMapApp, createMockApp, type MockApp } from "../../testHelpers";

const toast = vi.hoisted(() => ({ showToast: vi.fn(), dismissToast: vi.fn() }));
vi.mock("../../../../flown/frontend/utils/toast", () => toast);

describe("followTileFailures", () => {
  let app: MockApp;
  let lifetime: AbortController;

  beforeEach(() => {
    lifetime = new AbortController();
    app = createMockApp({ signal: lifetime.signal });
    followTileFailures(asMapApp(app), app.map as unknown as MapLibreMap);
    toast.showToast.mockClear();
    toast.dismissToast.mockClear();
  });

  afterEach(() => lifetime.abort());

  const fail = (sourceId: string, times = FAILURES_TO_SAY): void => {
    for (let i = 0; i < times; i++) {
      app.map!.emit("error", { sourceId, error: new Error("Failed to fetch") });
    }
  };
  const tile = (sourceId: string, state: string): void =>
    app.map!.emit("sourcedata", { sourceId, tile: { state } });

  it.each([
    ["satellite", "satelliteVisible", "The satellite imagery"],
    ["aviation", "aviationVisible", "The aviation charts"],
    ["terrain", "threeDVisible", "The relief"],
  ] as const)("says once that no tile of %s came", (source, key, name) => {
    app[key] = true;
    fail(source, FAILURES_TO_SAY - 1);
    expect(toast.showToast).not.toHaveBeenCalled();

    fail(source, 20);
    expect(toast.showToast).toHaveBeenCalledOnce();
    expect(toast.showToast).toHaveBeenCalledWith(
      `${name} could not be loaded`,
      "info",
      expect.objectContaining({ label: "Retry" }),
    );

    // Turned off, it takes the word back, and says it again the next time
    toast.dismissToast.mockClear();
    app[key] = false;
    expect(toast.dismissToast).toHaveBeenCalledWith(
      `${name} could not be loaded`,
    );
    fail(source);
    expect(toast.showToast).toHaveBeenCalledOnce();
    app[key] = true;
    fail(source);
    expect(toast.showToast).toHaveBeenCalledTimes(2);
  });

  it("says nothing of the holes in a layer that draws", () => {
    app.satelliteVisible = true;
    // One the server does not have (404), which is no error
    tile("satellite", "errored");
    fail("satellite", FAILURES_TO_SAY - 1);
    tile("satellite", "loaded");
    fail("satellite", 20);

    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("takes the word back once a tile has loaded after all", () => {
    app.satelliteVisible = true;
    fail("satellite");
    toast.dismissToast.mockClear();
    tile("aviation", "loaded");
    expect(toast.dismissToast).not.toHaveBeenCalledWith(
      "The satellite imagery could not be loaded",
    );

    tile("satellite", "loaded");

    expect(toast.dismissToast).toHaveBeenCalledWith(
      "The satellite imagery could not be loaded",
    );
  });

  it("asks for the tiles again on Retry, and says so if they fail again", () => {
    app.aviationVisible = true;
    fail("aviation");
    const { run } = toast.showToast.mock.lastCall![2] as {
      run: () => boolean;
    };

    app.map!.refreshTiles.mockReturnValue(undefined);
    expect(run()).toBe(true);
    expect(app.map!.refreshTiles).toHaveBeenCalledWith("aviation");
    fail("aviation");
    expect(toast.showToast).toHaveBeenCalledTimes(2);
  });

  it("leaves the tiles of the base map alone, and the map with the app", () => {
    app.satelliteVisible = true;
    fail("carto", 20);
    expect(toast.showToast).not.toHaveBeenCalled();

    lifetime.abort();
    expect(app.map!.listenerCount("error")).toBe(0);
    expect(app.map!.listenerCount("sourcedata")).toBe(0);
  });
});

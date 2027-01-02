import { describe, it, expect, beforeEach, vi } from "vitest";
import type { LngLat } from "maplibre-gl";
import { followLinkedFlights } from "../../../../flown/frontend/ui/linkedFlights";
import type { KMLDataset } from "../../../../flown/frontend/types";
import { createMockApp, asMapApp, type MockApp } from "../../testHelpers";

const data = { path_info: [], path_segments: [] } as unknown as KMLDataset;

describe("the flights of a link without a view", () => {
  let app: MockApp;
  let lifetime: AbortController;
  const frameLinked = vi.fn(() => Promise.resolve());
  const state = { linked: true, unframed: false, scheduleSave: vi.fn() };

  const settled = () => new Promise((resolve) => setTimeout(resolve));
  /** The start of the page, up to the end of its first load */
  const open = (loaded: KMLDataset | null): void => {
    const loadOver = followLinkedFlights(asMapApp(app));
    app.currentData = loaded;
    loadOver();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    lifetime = new AbortController();
    Object.assign(state, { linked: true, unframed: false });
    app = createMockApp({ signal: lifetime.signal, currentData: null });
    app.selectedYear = "2025";
    app.selectedPathIds = new Set([365]);
    Object.assign(app.stateManager, state);
    Object.assign(app.pathSelection, { frameLinked });
  });

  const unframed = (): unknown =>
    (app.stateManager as unknown as typeof state).unframed;

  it("come into view with the first load, and the address then has it", async () => {
    const loadOver = followLinkedFlights(asMapApp(app));
    expect(unframed()).toBe(true);

    app.currentData = data;
    loadOver();
    expect(frameLinked).toHaveBeenCalledOnce();
    // Not before the map is on its way: a reload would open elsewhere
    expect(unframed()).toBe(true);
    await settled();

    expect(unframed()).toBe(false);
    expect(app.stateManager.scheduleSave).toHaveBeenCalledOnce();
  });

  it("leave the view out of the address until the map is there", async () => {
    app.map!.isMoving.mockReturnValue(true);
    open(data);
    await settled();
    expect(unframed()).toBe(true);

    app.map!.emit("moveend");
    expect(unframed()).toBe(false);
  });

  it("are left to the intro that frames them, the address without a view until it has", async () => {
    app.map!.isMoving.mockReturnValue(true);
    const loadOver = followLinkedFlights(asMapApp(app));
    app.currentData = data;
    loadOver(Promise.resolve(true));
    await settled();
    expect(frameLinked).not.toHaveBeenCalled();
    expect(unframed()).toBe(true);

    app.map!.emit("moveend");
    expect(unframed()).toBe(false);
  });

  it("come into view where the intro does not play", async () => {
    const loadOver = followLinkedFlights(asMapApp(app));
    app.currentData = data;
    loadOver(Promise.resolve(false));
    await settled();
    expect(frameLinked).toHaveBeenCalledOnce();
    expect(unframed()).toBe(false);
  });

  it.each<[string, () => void]>([
    ["another year", () => (app.selectedYear = "2019")],
    ["an aircraft", () => (app.selectedAircraft = "D-EAGJ")],
    ["other flights", () => (app.selectedPathIds = new Set([1]))],
  ])(
    "stay where they are once the visitor picks %s while the code of the intro comes (regression)",
    async (_, pick) => {
      let decide = (_played: boolean): void => {};
      const loadOver = followLinkedFlights(asMapApp(app));
      app.currentData = data;
      loadOver(new Promise((resolve) => (decide = resolve)));

      pick();
      expect(unframed()).toBe(false);
      decide(false);
      await settled();

      expect(frameLinked).not.toHaveBeenCalled();
    },
  );

  it("come into view with a load after a failed one, once", async () => {
    open(null);
    expect(frameLinked).not.toHaveBeenCalled();
    expect(unframed()).toBe(true);

    app.currentData = data;
    await settled();
    expect(frameLinked).toHaveBeenCalledOnce();
    expect(unframed()).toBe(false);

    app.store.batch(() => {
      app.currentData = { ...data };
      app.selectedPathIds = new Set([1]);
    });
    await settled();
    expect(frameLinked).toHaveBeenCalledOnce();
  });

  it.each<[string, () => void]>([
    ["picks another year", () => (app.selectedYear = "2019")],
    ["picks an aircraft", () => (app.selectedAircraft = "D-EAGJ")],
    ["selects others", () => (app.selectedPathIds = new Set([1]))],
    [
      "zooms the map about its centre",
      () => app.map!.emit("movestart", { originalEvent: {} }),
    ],
    [
      "goes elsewhere with the search",
      () => {
        app.map!.flyTo({ center: [1, 2] });
        app.map!.emit("moveend");
      },
    ],
  ])(
    "stay where they are once the visitor %s after a failed load",
    async (_, act) => {
      open(null);

      act();
      expect(unframed()).toBe(false);
      expect(app.stateManager.scheduleSave).toHaveBeenCalledOnce();
      app.currentData = data;
      await settled();

      expect(frameLinked).not.toHaveBeenCalled();
    },
  );

  it("stay where they are for another year's data, which comes with the year", async () => {
    open(null);

    app.store.batch(() => {
      app.selectedYear = "2019";
      app.currentData = data;
    });
    await settled();

    expect(frameLinked).not.toHaveBeenCalled();
    expect(unframed()).toBe(false);
  });

  it("wait through a move of the page that keeps the view", () => {
    open(null);
    app.map!.emit("movestart");
    // 3D tilts the map about its centre, which the rounding moves
    const { lng, lat } = app.map!.getCenter();
    app.map!.getCenter.mockReturnValue({
      lng: lng + 3e-13,
      lat: lat - 1e-13,
    } as LngLat);
    app.map!.emit("moveend");
    expect(unframed()).toBe(true);
  });

  it("are framed alone, not a flight picked while their framing waits", async () => {
    let arrive = (): void => {};
    frameLinked.mockReturnValueOnce(
      new Promise<void>((resolve) => (arrive = resolve)),
    );
    open(null);
    app.currentData = data;
    expect(frameLinked).toHaveBeenCalledOnce();

    app.selectedPathIds = new Set([365, 7]);
    arrive();
    await settled();

    expect(frameLinked).toHaveBeenCalledOnce();
    expect(unframed()).toBe(false);
  });

  it.each<[string, () => void]>([
    [
      "the last visit's",
      () => Object.assign(app.stateManager, { linked: false }),
    ],
    [
      "of a link with a view",
      () => (app.savedState = { center: { lat: 50, lng: 8 } }),
    ],
    [
      "of a link with a cross-section",
      () => (app.crossSectionLine = "50,8,51,9"),
    ],
    ["of a link without flights", () => (app.selectedPathIds = new Set())],
  ])("are not waited for: %s", (_, given) => {
    given();
    open(data);
    expect(unframed()).toBe(false);
    expect(frameLinked).not.toHaveBeenCalled();
  });

  it("leaves nothing behind on the map, nor a save, once the app is gone", () => {
    open(null);
    expect(app.map!.listenerCount("moveend")).toBe(1);
    lifetime.abort();
    expect(app.map!.listenerCount("movestart")).toBe(0);
    expect(app.map!.listenerCount("moveend")).toBe(0);
    expect(app.stateManager.scheduleSave).not.toHaveBeenCalled();
  });
});

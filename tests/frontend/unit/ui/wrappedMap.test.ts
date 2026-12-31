/**
 * Wrapped's map: the overview the dialog fits it to, of the flights the
 * cards describe, and the destinations the map flies to from their list.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetSiteData } from "../../../../flown/frontend/state/siteData";
import { WrappedManager } from "../../../../flown/frontend/ui/wrappedManager";
import {
  FIT_PADDING,
  overviewBounds,
} from "../../../../flown/frontend/ui/wrappedMap";
import * as motion from "../../../../flown/frontend/utils/motion";
import { asMapApp, type MockApp } from "../../testHelpers";
import {
  createWrappedMockApp,
  el,
  installAirports,
  mountWrappedDom,
} from "./wrappedTestSetup";

/** The dialog moves the map in and measures it this long after opening */
const MAP_IN_DIALOG_MS = 150;

describe("Wrapped's map", () => {
  let wrappedManager: WrappedManager;
  let mockApp: MockApp;

  const map = (): NonNullable<MockApp["map"]> => mockApp.map!;

  beforeEach(() => {
    vi.useFakeTimers();
    installAirports();
    mountWrappedDom();
    mockApp = createWrappedMockApp();
    // Nothing to wait for: the map reveals itself at once
    map().loaded.mockReturnValue(true);
    wrappedManager = new WrappedManager(asMapApp(mockApp));
  });

  afterEach(() => {
    wrappedManager.destroy();
    vi.useRealTimers();
    document.body.innerHTML = "";
    resetSiteData();
  });

  /** Open the dialog and let the map into it */
  async function open(): Promise<void> {
    wrappedManager.showWrapped();
    await vi.advanceTimersByTimeAsync(MAP_IN_DIALOG_MS);
  }

  /** The last call of a camera move, options and event data */
  function lastMove(move: "flyTo" | "fitBounds"): unknown[] | undefined {
    return map()[move].mock.lastCall;
  }

  describe("the overview", () => {
    it("is fitted north up and flat, as the dialog opens and again once the map is in it", async () => {
      await open();

      expect(map().fitBounds).toHaveBeenCalledTimes(2);
      for (const [bounds, options] of map().fitBounds.mock.calls) {
        expect(bounds).toEqual(overviewBounds(asMapApp(mockApp)));
        expect(options).toMatchObject({
          padding: FIT_PADDING,
          bearing: 0,
          pitch: 0,
        });
      }
    });

    it("is of every flight for all years and aircraft, and of the flights a filter keeps", () => {
      const app = asMapApp(mockApp);
      mockApp.selectedYear = "all";
      mockApp.selectedAircraft = "all";
      const whole = overviewBounds(app);

      mockApp.selectedYear = "2024";
      const year = overviewBounds(app);
      expect(year).not.toEqual(whole);

      // Nothing to measure, of a filter that keeps no flight or before
      // the data is there: the bounds of the site
      mockApp.selectedYear = "1999";
      expect(overviewBounds(app)).toEqual(whole);
      mockApp.selectedYear = "2024";
      mockApp.currentData = null;
      expect(overviewBounds(app)).toEqual(whole);
    });

    it("follows new data to the flights now there", async () => {
      await open();
      const opened = overviewBounds(asMapApp(mockApp));
      map().fitBounds.mockClear();

      // A year that finished loading
      const history = mockApp.currentData!;
      mockApp.currentData = {
        ...history,
        path_info: history.path_info.slice(0, 1),
        path_segments: history.path_segments.filter(
          (segment) => segment.path_id === history.path_info[0]!.id,
        ),
      };

      expect(map().fitBounds).toHaveBeenCalledTimes(1);
      const refitted = lastMove("fitBounds")![0];
      expect(refitted).toEqual(overviewBounds(asMapApp(mockApp)));
      expect(refitted).not.toEqual(opened);
    });
  });

  describe("destinations", () => {
    /** Point at the row of `code`, and rest there */
    async function hover(
      code: string,
      pointerType = "mouse",
      rest = 300,
    ): Promise<void> {
      const row = [
        ...el("wrapped-airports-grid").querySelectorAll(".destination"),
      ].find((r) => r.querySelector(".destination-code")?.textContent === code);
      const event = new Event("pointerover", { bubbles: true });
      Object.assign(event, { pointerType });
      row!.querySelector(".destination-name")!.dispatchEvent(event);
      await vi.advanceTimersByTimeAsync(rest);
    }

    async function leave(rest = 300): Promise<void> {
      const event = new Event("pointerleave");
      Object.assign(event, { pointerType: "mouse" });
      el("wrapped-airports-grid").dispatchEvent(event);
      await vi.advanceTimersByTimeAsync(rest);
    }

    beforeEach(async () => {
      await open();
      map().flyTo.mockClear();
      map().fitBounds.mockClear();
    });

    it("flies the map to the one the pointer rests on, and back to the overview after", async () => {
      await hover("LOWW");
      expect(lastMove("flyTo")![0]).toMatchObject({ center: [16.57, 48.11] });

      await hover("EDDM");
      expect(map().flyTo).toHaveBeenCalledTimes(2);
      expect(lastMove("flyTo")![0]).toMatchObject({ center: [11.79, 48.35] });

      await leave();
      expect(lastMove("fitBounds")![1]).toMatchObject({ bearing: 0, pitch: 0 });
    });

    it("leaves a pointer on its way through the list, and a view the user moved to, alone", async () => {
      // Through two rows without resting on either
      await hover("LOWW", "mouse", 100);
      await hover("EDDM");
      expect(map().flyTo).toHaveBeenCalledOnce();
      expect(lastMove("flyTo")![0]).toMatchObject({ center: [11.79, 48.35] });
      await leave();
      expect(map().fitBounds).toHaveBeenCalledOnce();

      // Nothing flown, nothing to fly back from
      map().fitBounds.mockClear();
      await leave();
      expect(map().fitBounds).not.toHaveBeenCalled();

      // A press on the map drops the flight back as it waits, and the one
      // to a destination
      await hover("LOWW");
      await leave(0);
      map().getContainer().dispatchEvent(new Event("pointerdown"));
      await hover("EDDM", "mouse", 0);
      map().getContainer().dispatchEvent(new Event("wheel"));
      await vi.runAllTimersAsync();
      expect(map().fitBounds).not.toHaveBeenCalled();
      expect(map().flyTo).toHaveBeenCalledTimes(2);
    });

    it("does not fly to a row the pointer has left before it rested", async () => {
      await hover("LOWW", "mouse", 100);
      await leave();
      await vi.runAllTimersAsync();
      expect(map().flyTo).not.toHaveBeenCalled();
    });

    it("drops the wait for a row once the pointer rests on a country's heading", async () => {
      await hover("LOWW", "mouse", 100);
      const heading = el("wrapped-airports-grid").querySelector(
        ".country-group-title",
      )!;
      const event = new Event("pointerover", { bubbles: true });
      Object.assign(event, { pointerType: "mouse" });
      heading.dispatchEvent(event);
      await vi.advanceTimersByTimeAsync(1000);

      expect(map().flyTo).not.toHaveBeenCalled();
    });

    it("does not follow a finger, reduced motion, or a closed dialog", async () => {
      await hover("LOWW", "touch");
      vi.spyOn(motion, "prefersReducedMotion").mockReturnValue(true);
      await hover("EDDM");
      vi.mocked(motion.prefersReducedMotion).mockReturnValue(false);
      wrappedManager.closeWrapped();
      await hover("LOWW");
      await vi.runAllTimersAsync();
      expect(map().flyTo).not.toHaveBeenCalled();

      // Nor a pointer resting as the dialog closes
      wrappedManager.showWrapped();
      const row = el("wrapped-airports-grid").querySelector(".destination")!;
      row.dispatchEvent(new Event("pointerover", { bubbles: true }));
      wrappedManager.closeWrapped();
      await vi.runAllTimersAsync();
      expect(map().flyTo).not.toHaveBeenCalled();
    });
  });
});

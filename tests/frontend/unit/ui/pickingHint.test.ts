/**
 * hintAtPicking: a click on a flight over the heat alone says how flights
 * are picked.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Point } from "maplibre-gl";
import { pixelDistance } from "../../../../flown/frontend/ui/pathHover";
import {
  hintAtPicking,
  PICKING_HINT,
} from "../../../../flown/frontend/ui/pickingHint";
import type { ToastAction } from "../../../../flown/frontend/utils/toast";
import {
  asMapApp,
  createDataset,
  createMockApp,
  createSegment,
  type MockApp,
} from "../../testHelpers";

const toast = vi.hoisted(() => ({
  showToast: vi.fn(),
  dismissToast: vi.fn(),
}));
vi.mock("../../../../flown/frontend/utils/toast", () => toast);

describe("hintAtPicking", () => {
  let app: MockApp;

  /** A click `down` pixels below the middle of the flight */
  function click(down = 0): void {
    const { x, y } = app.map!.project([16.5, 48.5]);
    hintAtPicking(asMapApp(app), new Point(x, y + down), pixelDistance);
  }

  beforeEach(() => {
    toast.showToast.mockClear();
    toast.dismissToast.mockClear();
    app = createMockApp({
      heatmapVisible: true,
      currentData: createDataset(
        [{ id: 1, year: 2025, aircraft_registration: "D-ABCD" }],
        [
          createSegment({
            path_id: 1,
            coords: [
              [48.5, 16],
              [48.5, 17],
            ],
          }),
        ],
      ),
    });
  });

  it("says once how to pick a flight, for a click on one", () => {
    click(13);
    expect(toast.showToast).not.toHaveBeenCalled();

    click(11);
    expect(toast.showToast).toHaveBeenCalledExactlyOnceWith(
      PICKING_HINT,
      "info",
      expect.objectContaining({ label: "Altitude" }),
    );
    click();
    expect(toast.showToast).toHaveBeenCalledOnce();
  });

  it("offers the switch it names, and goes as a colour layer comes", () => {
    click();
    const { run } = toast.showToast.mock.calls[0]![2] as ToastAction;

    // Under Wrapped, which holds the map, it waits
    app.wrappedVisible = true;
    expect(run()).toBe(false);
    expect(app.uiToggles.toggleAltitude).not.toHaveBeenCalled();
    app.wrappedVisible = false;

    expect(run()).toBe(true);
    expect(app.uiToggles.toggleAltitude).toHaveBeenCalledOnce();

    expect(toast.dismissToast).not.toHaveBeenCalled();
    app.airspeedVisible = true;
    expect(toast.dismissToast).toHaveBeenCalledExactlyOnceWith(PICKING_HINT);
    app.airspeedVisible = false;
    expect(toast.dismissToast).toHaveBeenCalledOnce();
  });

  it("says nothing on a flight the filter hides", () => {
    app.selectedAircraft = "D-EFGH";
    click();
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it.each([
    "altitudeVisible",
    "airspeedVisible",
    "threeDVisible",
    "isolateSelection",
  ] as const)("says nothing with %s on", (key) => {
    app.selectedPathIds = new Set([1]);
    app[key] = true;
    click();
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("says nothing with the heatmap off, when no flight is drawn", () => {
    app.heatmapVisible = false;
    click();
    expect(toast.showToast).not.toHaveBeenCalled();
  });
});

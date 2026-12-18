import { afterEach, describe, expect, it } from "vitest";
import { followFlightOverview } from "../../../../flown/frontend/ui/flightOverview";
import {
  asMapApp,
  createDataset,
  createMockApp,
  MOCK_PATH_INFO,
  MOCK_SEGMENTS,
} from "../../testHelpers";

describe("flight overview", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("counts unique airports and keeps both layouts in sync with the filter and selection", () => {
    const fields =
      '<span class="overview-data"><span class="overview-label"></span><strong class="overview-time"></strong><span class="overview-counts"></span></span>';
    document.body.innerHTML =
      fields + '<button id="phone-summary">' + fields + "</button>";
    const desktop = document.querySelector<HTMLElement>(".overview-data")!;
    const phone = document.querySelector("#phone-summary")!;
    const app = createMockApp({
      currentData: null,
      selectedYear: "all",
      selectedAircraft: "all",
    });
    followFlightOverview(asMapApp(app));
    expect(desktop.hidden).toBe(true);
    app.currentData = createDataset(MOCK_PATH_INFO, MOCK_SEGMENTS);
    expect(desktop.hidden).toBe(false);
    expect(desktop.textContent).toContain("4 flights");
    app.selectedAircraft = "D-EAGJ";
    expect(desktop.textContent).toMatch(
      /Flight time0h 01m2 flights · [\d,]+ nm · 2 airports/,
    );
    expect(phone.textContent).toContain("2 flights · 2 airports");
    app.selectedPathIds = new Set([2, 4]);
    expect(desktop.textContent).toMatch(
      /^Distance[\d,]+ nm1 flight · 2 airports/,
    );
    app.selectedYear = "2024";
    expect(desktop.hidden).toBe(true);
  });
});

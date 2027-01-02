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
    expect(desktop.textContent).toMatch(/^Flight time, all years\d.*4 flights/);
    expect(phone.textContent).toMatch(/min4 flights, 1 timed · /);
    app.selectedAircraft = "D-EAGJ";
    expect(desktop.textContent).toMatch(
      /^Flight time, all years · D-EAGJ1 min2 flights, 1 timed · [\d,]+ NM · 2 airports/,
    );
    expect(phone.textContent).toMatch(
      /1 minD-EAGJ: 2 flights, 1 timed · 2 airports$/,
    );
    app.selectedPathIds = new Set([2, 4]);
    expect(desktop.textContent).toMatch(
      /^Distance, selected[\d,]+ NM1 flight · 2 airports/,
    );
    // The label says that they are the selected ones
    expect(phone.textContent).toMatch(/NM1 flight · 2 airports$/);
    app.selectedPathIds = new Set();
    app.selectedYear = "2025";
    expect(desktop.textContent).toMatch(/^Flight time 2025 · D-EAGJ1 min/);
    // On a phone in place of the year, which it has no room for as well
    expect(phone.textContent).toMatch(
      /1 minD-EAGJ: 2 flights, 1 timed · 2 airports$/,
    );
    app.selectedAircraft = "all";
    expect(desktop.textContent).toMatch(/^Flight time 2025\d/);
    expect(phone.textContent).toMatch(
      /2025: \d flights, 1 timed · \d airports$/,
    );
    app.selectedAircraft = "D-EAGJ";
    app.selectedYear = "2024";
    expect(desktop.hidden).toBe(true);
  });

  it("names the flights of a link as shared and the visitor's own as theirs", () => {
    document.body.innerHTML =
      '<span class="overview-data"><span class="overview-label"></span><strong class="overview-time"></strong><span class="overview-counts"></span></span>';
    const label = document.querySelector(".overview-label")!;
    const app = createMockApp({
      currentData: createDataset(MOCK_PATH_INFO, MOCK_SEGMENTS),
      selectedYear: "all",
      selectedAircraft: "all",
    });
    Object.defineProperty(app.stateManager, "received", {
      get: () => app.isolateSelection,
    });
    followFlightOverview(asMapApp(app));

    app.store.batch(() => {
      app.selectedPathIds = new Set([2, 4]);
      app.isolateSelection = true;
    });
    expect(label.textContent).toBe("Distance, shared");
    app.isolateSelection = false;
    expect(label.textContent).toBe("Distance, selected");

    app.config.localFlights = {} as NonNullable<typeof app.config.localFlights>;
    app.selectedPathIds = new Set();
    expect(label.textContent).toBe("Your flights, all years");
    app.selectedYear = "2025";
    expect(label.textContent).toBe("Your flights 2025");
  });
});

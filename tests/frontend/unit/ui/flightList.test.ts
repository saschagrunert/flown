/**
 * The flight list: the Flights tab of the statistics rail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLUMNS,
  FlightList,
  flightRows,
  nextSort,
  searchRows,
  sortRows,
} from "../../../../flown/frontend/ui/flightList";
import type { PathInfo } from "../../../../flown/frontend/types";
import type { PickList } from "../../../../flown/frontend/ui/pathSelection";
import {
  resetSiteData,
  siteData,
} from "../../../../flown/frontend/state/siteData";
import {
  asMapApp,
  createDataset,
  createMockApp,
  createSegment,
  type MockApp,
} from "../../testHelpers";

const pathInfo: PathInfo[] = [
  {
    id: 11,
    year: 2025,
    aircraft_registration: "D-EAGJ",
    aircraft_type: "DA20",
    start_airport: "EDAQ Halle-Oppin",
    end_airport: "EDDP Leipzig",
    max_altitude_ft: 3500,
    landings: 1,
    touch_and_goes: 3,
    go_arounds: 0,
  },
  {
    id: 12,
    year: 2024,
    aircraft_registration: "D-ESST",
    aircraft_type: "C172",
    start_airport: "EDDP Leipzig",
    end_airport: "EDAQ Halle-Oppin",
    max_altitude_ft: 5200,
  },
  {
    id: 13,
    year: 2025,
    start_airport: "EDDP Leipzig",
    end_airport: "Somewhere <b>odd</b>",
    landings: 2,
    touch_and_goes: 1,
    go_arounds: 0,
  },
];

/** Flight 11 flies 20 min, 12 has no times, 13 no segments at all */
const segments = [
  createSegment({
    path_id: 11,
    time: 0,
    coords: [
      [51.55, 12.05],
      [51.42, 12.24],
    ],
  }),
  createSegment({
    path_id: 11,
    time: 1200,
    coords: [
      [51.42, 12.24],
      [51.42, 12.24],
    ],
  }),
  createSegment({
    path_id: 12,
    coords: [
      [51.42, 12.24],
      [51.0, 13.0],
    ],
  }),
];

const RAIL = `
  <h2 id="stats-rail-title"><span class="stats-title-text">Statistics</span></h2>
  <div id="stats-rail-tabs" role="tablist" hidden>
    <button id="stats-tab" role="tab" aria-selected="true">Statistics</button>
    <button id="flights-tab" role="tab" aria-selected="false" tabindex="-1">Flights</button>
  </div>
  <div id="stats-panel" role="tabpanel"></div>
  <div id="flight-list-panel" role="tabpanel" hidden></div>
`;

describe("FlightList", () => {
  let mockApp: MockApp;
  let list: FlightList;

  const panel = (): HTMLElement =>
    document.getElementById("flight-list-panel")!;
  const rows = (): HTMLTableRowElement[] => [
    ...panel().querySelectorAll<HTMLTableRowElement>("tbody tr"),
  ];
  const cells = (): string[][] =>
    rows().map((row) =>
      [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
    );
  const routes = (): string[] => cells().map((row) => row[0]!);
  const header = (key: string): HTMLElement =>
    panel().querySelector<HTMLElement>(`th[data-sort="${key}"]`)!;
  const search = (query: string): void => {
    const input = panel().querySelector("input")!;
    input.value = query;
    input.dispatchEvent(new Event("input"));
  };
  const count = (): string =>
    panel().querySelector(".flights-count")!.textContent;
  const title = (): string =>
    document.querySelector("#stats-rail-title")!.textContent;

  beforeEach(() => {
    siteData.airports = [
      { name: "EDAQ Halle-Oppin", lat: 51.55, lon: 12.05, code: "EDAQ" },
      { name: "EDDP Leipzig", lat: 51.42, lon: 12.24, code: "EDDP" },
      { name: "Somewhere <b>odd</b>", lat: 51, lon: 13 },
    ];
    document.body.innerHTML = RAIL;
    mockApp = createMockApp({
      currentData: createDataset(pathInfo, segments),
      selectedYear: "all",
      statsPanelVisible: true,
      flightListVisible: true,
    });
    list = new FlightList(asMapApp(mockApp));
  });

  afterEach(() => {
    list.destroy();
    resetSiteData();
    document.body.innerHTML = "";
  });

  it("lists every flight of the filter in file order, year only", () => {
    expect(cells()).toEqual([
      ["EDAQ → EDDP", "D-EAGJ", "2025", "20m", "11", "3,500", "1"],
      // No times, so no landings either
      ["EDDP → EDAQ", "D-ESST", "2024", "—", "38", "5,200", "—"],
      // No code, no aircraft, no segments: the stand-ins, and escaped
      ["EDDP → Somewhere <b>odd</b>", "—", "2025", "—", "—", "—", "2"],
    ]);
    expect(panel().querySelector("tbody b")).toBeNull();
    expect(count()).toBe("3 flights");

    mockApp.selectedYear = "2025";

    expect(routes()).toEqual(["EDAQ → EDDP", "EDDP → Somewhere <b>odd</b>"]);
    expect(count()).toBe("2 flights");
  });

  it("names the airports by their codes once airports.json comes late", () => {
    // Its Retry: nothing the list follows in the store changes with it
    const airports = siteData.airports;
    siteData.airports = null;
    mockApp.selectedYear = "2024";
    expect(routes()).toEqual(["EDDP Leipzig → EDAQ Halle-Oppin"]);

    siteData.airports = airports;
    list.update();

    expect(routes()).toEqual(["EDDP → EDAQ"]);
  });

  it("leaves the Year column out while one year is shown", () => {
    const table = (): HTMLElement => panel().querySelector("table")!;
    expect(table().classList.contains("one-year")).toBe(false);

    mockApp.selectedYear = "2025";
    expect(table().classList.contains("one-year")).toBe(true);
    // The column the stylesheet hides is the year's
    expect(COLUMNS[2]!.key).toBe("year");

    mockApp.selectedYear = "all";
    expect(table().classList.contains("one-year")).toBe(false);
  });

  it("says the touch-and-goes with the full stops", () => {
    const landings = COLUMNS.findIndex((column) => column.key === "landings");
    const titles = rows().map((row) =>
      row.children[landings]!.getAttribute("title"),
    );

    expect(titles).toEqual([
      "1 full stop, 3 touch-and-goes",
      null,
      "2 full stops, 1 touch-and-go",
    ]);
    expect(
      header("landings").querySelector("button")!.getAttribute("title"),
    ).toBe("Full-stop landings");
    // What a screen reader names the button and the column's cells by,
    // not "Ldg" alone: the full name, unseen, after the short label, which
    // the name has to start with for voice control
    const button = header("landings").querySelector("button")!;
    expect(button.textContent).toBe("Ldg, Full-stop landings");
    expect(button.querySelector(".visually-hidden")!.textContent).toBe(
      ", Full-stop landings",
    );
    // A column whose label is its name says it once
    expect(header("route").textContent).toBe("Route");
    expect(header("route").querySelector(".visually-hidden")).toBeNull();
  });

  it("sorts by the landings, the flights without them last", () => {
    const button = header("landings").querySelector("button")!;

    button.click();
    expect(routes()).toEqual([
      "EDAQ → EDDP",
      "EDDP → Somewhere <b>odd</b>",
      "EDDP → EDAQ",
    ]);

    button.click();
    expect(routes()).toEqual([
      "EDDP → Somewhere <b>odd</b>",
      "EDAQ → EDDP",
      "EDDP → EDAQ",
    ]);
  });

  it("has a column header with a sort button for every column", () => {
    const headers = [...panel().querySelectorAll("thead th")];

    expect(headers.map((th) => th.getAttribute("data-sort"))).toEqual(
      COLUMNS.map((column) => column.key),
    );
    for (const th of headers) {
      expect(th.getAttribute("scope")).toBe("col");
      expect(th.querySelector("button")).not.toBeNull();
      expect(th.hasAttribute("aria-sort")).toBe(false);
    }
  });

  it("sorts up, down and back to file order, with aria-sort", () => {
    const button = header("altitude").querySelector("button")!;

    button.click();
    expect(header("altitude").getAttribute("aria-sort")).toBe("ascending");
    // A flight without the figure goes last either way
    expect(routes()[0]).toBe("EDAQ → EDDP");
    expect(routes()[2]).toBe("EDDP → Somewhere <b>odd</b>");

    button.click();
    expect(header("altitude").getAttribute("aria-sort")).toBe("descending");
    expect(routes()[0]).toBe("EDDP → EDAQ");
    expect(routes()[2]).toBe("EDDP → Somewhere <b>odd</b>");

    button.click();
    expect(header("altitude").hasAttribute("aria-sort")).toBe(false);
    expect(routes()[0]).toBe("EDAQ → EDDP");
  });

  it("keeps one sorted column", () => {
    header("year").querySelector("button")!.click();
    header("route").querySelector("button")!.click();

    expect(header("year").hasAttribute("aria-sort")).toBe(false);
    expect(header("route").getAttribute("aria-sort")).toBe("ascending");
  });

  it("searches codes, airport names, registrations, types and years, accents or not", () => {
    search("edaq");
    expect(routes()).toEqual(["EDAQ → EDDP", "EDDP → EDAQ"]);
    expect(count()).toBe("2 of 3 flights");

    search("  c172 ");
    expect(routes()).toEqual(["EDDP → EDAQ"]);

    search("leipzig d-eagj");
    expect(routes()).toEqual(["EDAQ → EDDP"]);

    search("léipzig d-eagj");
    expect(routes()).toEqual(["EDAQ → EDDP"]);

    search("2025 edaq");
    expect(routes()).toEqual(["EDAQ → EDDP"]);

    search("LZIB");
    expect(cells()).toEqual([["No flight matches"]]);
    expect(count()).toBe("0 of 3 flights");

    search("");
    expect(rows()).toHaveLength(3);
  });

  it("searches the model names of aircraft.json, which can load late", () => {
    search("skyhawk");
    expect(count()).toBe("0 of 3 flights");

    mockApp.aircraftModels = { "D-ESST": "Cessna 172 Skyhawk" };
    list.update();
    expect(routes()).toEqual(["EDDP → EDAQ"]);

    search("cessna edaq");
    expect(count()).toBe("1 of 3 flights");
  });

  it("takes an Escape in the empty search from the phone's sheet", () => {
    const input = panel().querySelector("input")!;
    const taken = (key = "Escape"): boolean =>
      !input.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    // Beside the map there is no sheet to close
    expect(taken()).toBe(false);

    mockApp.mobileBar = {
      isVisible: () => true,
    } as unknown as MockApp["mobileBar"];
    expect(taken()).toBe(true);
    expect(taken("Tab")).toBe(false);
  });

  it.each([true, false])(
    "empties the search with an Escape (on a phone: %s)",
    (phone) => {
      mockApp.mobileBar = {
        isVisible: () => phone,
      } as unknown as MockApp["mobileBar"];
      const input = panel().querySelector("input")!;
      const escape = (init: KeyboardEventInit): KeyboardEvent => {
        const event = new KeyboardEvent("keydown", {
          key: "Escape",
          cancelable: true,
          ...init,
        });
        input.dispatchEvent(event);
        return event;
      };
      search("zz");
      expect(count()).toBe("0 of 3 flights");

      // Those belong to the input method, the second one in Safari
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        expect(escape(init).defaultPrevented).toBe(false);
        expect(input.value).toBe("zz");
      }

      expect(escape({}).defaultPrevented).toBe(phone);
      expect(input.value).toBe("");
      expect(rows()).toHaveLength(3);
      expect(count()).toBe("3 flights");
    },
  );

  it("keeps the search and the sort through a filter change", () => {
    header("time").querySelector("button")!.click();
    search("edd");

    mockApp.selectedAircraft = "D-ESST";

    expect(routes()).toEqual(["EDDP → EDAQ"]);
    expect(header("time").getAttribute("aria-sort")).toBe("ascending");
  });

  it("hands a click anywhere on a row to the selection, with the rows' order", () => {
    const [first, second, third] = rows();
    const pick = mockApp.pathSelection.pickFromList;

    first!.querySelector("button")!.click();
    second!.querySelector("td")!.click();
    third!.querySelector<HTMLElement>(".pick-box")!.click();

    // A plain pick, Ctrl, Shift and the checkbox are PathSelection's
    expect(
      (pick.mock.calls as [number, MouseEvent, PickList][]).map(
        ([id, event, list]) => [
          id,
          (event.target as Element).tagName,
          list.order,
        ],
      ),
    ).toEqual([
      [11, "BUTTON", [11, 12, 13]],
      [12, "TD", [11, 12, 13]],
      [13, "INPUT", [11, 12, 13]],
    ]);
    // One list for all of them, whose start of a range PathSelection moves
    const lists = new Set(
      (pick.mock.calls as [number, MouseEvent, PickList][]).map(
        ([, , list]) => list,
      ),
    );
    expect(lists.size).toBe(1);
  });

  it("names a flight's controls by the route, the aircraft, the year and the distance", () => {
    // Several circuits of the home field all read "Select EDAQ → EDAQ",
    // also of one aircraft in one year, and "EDAQ → EDAQ" for the button
    const names = (selector: string): (string | null)[] =>
      rows().map((row) =>
        row.querySelector(selector)!.getAttribute("aria-label"),
      );
    const labels = [
      "EDAQ → EDDP · D-EAGJ · 2025 · 11 NM",
      "EDDP → EDAQ · D-ESST · 2024 · 38 NM",
      "EDDP → Somewhere <b>odd</b> · 2025",
    ];
    expect(names(".pick-box")).toEqual(labels.map((l) => "Select " + l));
    expect(names(".flight-btn")).toEqual(labels);
    // The header of the row is said with each of its cells
    expect(names("th")).toEqual(routes());
  });

  it("keeps its scrolling box out of the tab order, which Firefox puts it in", () => {
    expect(
      panel().querySelector(".flights-scroll")!.getAttribute("tabindex"),
    ).toBe("-1");
  });

  it("names the table after its tab", () => {
    const table = panel().querySelector("table")!;
    expect(
      document.getElementById(table.getAttribute("aria-labelledby")!)!.id,
    ).toBe("flights-tab");
  });

  it("starts a Shift range afresh as the rows are sorted, searched or closed", () => {
    const pick = mockApp.pathSelection.pickFromList;
    const listOf = (): PickList => pick.mock.calls.at(-1)![2] as PickList;
    rows()[0]!.querySelector("td")!.click();
    listOf().anchor = 11;

    header("altitude").querySelector("button")!.click();
    rows()[0]!.querySelector("td")!.click();
    expect(listOf().anchor).toBeNull();
    listOf().anchor = 11;

    const search = panel().querySelector<HTMLInputElement>("input")!;
    search.value = "EDAQ";
    search.dispatchEvent(new Event("input"));
    rows()[0]!.querySelector("td")!.click();
    expect(listOf().anchor).toBeNull();
    listOf().anchor = 11;

    mockApp.statsPanelVisible = false;
    expect(listOf().anchor).toBeNull();
  });

  it("gives a Shift click the order the rows are shown in", () => {
    const header = panel().querySelector<HTMLElement>(
      'th[data-sort="altitude"] button',
    )!;
    header.click();
    header.click();
    const shown = rows().map((row) =>
      Number(row.querySelector("button")!.dataset["pathId"]),
    );

    rows()[0]!.querySelector("td")!.click();

    // Highest first, the flight without an altitude last
    expect(shown).toEqual([12, 11, 13]);
    expect(
      (mockApp.pathSelection.pickFromList.mock.calls[0]![2] as PickList).order,
    ).toEqual(shown);
  });

  it("marks the selected flights and follows the selection", () => {
    const pressed = (): (string | null)[] =>
      rows().map((row) =>
        row.querySelector("button")!.getAttribute("aria-pressed"),
      );
    const ticked = (): boolean[] =>
      rows().map(
        (row) => row.querySelector<HTMLInputElement>(".pick-box")!.checked,
      );
    expect(pressed()).toEqual(["false", "false", "false"]);

    mockApp.selectedPathIds = new Set([12, 13]);
    expect(pressed()).toEqual(["false", "true", "true"]);
    expect(ticked()).toEqual([false, true, true]);

    // And on rows written again
    search("edd");
    expect(pressed()).toEqual(["false", "true", "true"]);
    expect(ticked()).toEqual([false, true, true]);
  });

  describe("from the keyboard", () => {
    /** The rows Tab stops at, each on its checkbox and its button */
    const tabRows = (): string[] => {
      const stops = [
        ...panel().querySelectorAll<HTMLElement>('tbody [tabindex="0"]'),
      ].map((control) => control.closest("tr")!.textContent);
      expect(stops).toHaveLength(2 * new Set(stops).size);
      return rows().flatMap((row, i) =>
        stops.includes(row.textContent) ? [routes()[i]!] : [],
      );
    };
    const control = (row: number, name = ".flight-btn"): HTMLElement =>
      rows()[row]!.querySelector<HTMLElement>(name)!;
    /** Press a key on what has the focus; whether the list took it */
    const press = (key: string, isComposing = false): boolean =>
      !document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          isComposing,
          bubbles: true,
          cancelable: true,
        }),
      );

    it("moves through the rows with Up and Down, one of them in the tab order", () => {
      expect(tabRows()).toEqual(["EDAQ → EDDP"]);
      control(0).focus();

      expect(press("ArrowDown")).toBe(true);
      expect(document.activeElement).toBe(control(1));
      expect(tabRows()).toEqual(["EDDP → EDAQ"]);

      expect(press("ArrowUp")).toBe(true);
      expect(document.activeElement).toBe(control(0));
      // Nowhere to go, and other keys are not the list's
      expect(press("ArrowUp")).toBe(false);
      expect(press("ArrowRight")).toBe(false);
      expect(document.activeElement).toBe(control(0));

      control(1, ".pick-box").focus();
      press("ArrowDown");
      expect(document.activeElement).toBe(control(2, ".pick-box"));
      expect(press("ArrowDown")).toBe(false);
    });

    it("goes from the search and the headers down to the first row", () => {
      const input = panel().querySelector("input")!;
      input.focus();
      // That one picks among the candidates of an input method
      expect(press("ArrowDown", true)).toBe(false);
      expect(document.activeElement).toBe(input);

      expect(press("ArrowDown")).toBe(true);
      expect(document.activeElement).toBe(control(0));

      header("year").querySelector("button")!.focus();
      press("ArrowDown");
      expect(document.activeElement).toBe(control(0));

      search("no such flight");
      input.focus();
      expect(press("ArrowDown")).toBe(false);
    });

    it("goes on from the row clicked, on no control as well", () => {
      const scroller = panel().querySelector<HTMLElement>(".flights-scroll")!;
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      // What a press on a cell does ahead of its click
      scroller.focus();
      rows()[1]!.querySelector("td")!.click();
      expect(document.activeElement).toBe(control(1));
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
      expect(tabRows()).toEqual(["EDDP → EDAQ"]);
      press("ArrowDown");
      expect(document.activeElement).toBe(control(2));

      // A control of the row that has the focus keeps it
      control(0, ".pick-box").focus();
      control(0, ".pick-box").click();
      expect(document.activeElement).toBe(control(0, ".pick-box"));
      expect(tabRows()).toEqual(["EDAQ → EDDP"]);

      // Beside the rows, the key scrolls the list
      scroller.focus();
      expect(press("ArrowDown")).toBe(false);
      expect(document.activeElement).toBe(scroller);
      focus.mockRestore();
    });

    it("keeps a row in the tab order through a pick, a search and a sort", () => {
      mockApp.selectedPathIds = new Set([12]);
      expect(tabRows()).toEqual(["EDDP → EDAQ"]);

      // The picked one, wherever it is now, or else the first
      header("altitude").querySelector("button")!.click();
      expect(tabRows()).toEqual(["EDDP → EDAQ"]);
      search("d-eagj");
      expect(tabRows()).toEqual(["EDAQ → EDDP"]);

      // One the search leaves out has no row to go to
      mockApp.selectedPathIds = new Set([13]);
      expect(tabRows()).toEqual(["EDAQ → EDDP"]);
    });
  });

  it("writes nothing while its tab or the rail is closed", () => {
    list.destroy();
    document.body.innerHTML = RAIL;
    mockApp = createMockApp({
      currentData: createDataset(pathInfo, segments),
      selectedYear: "all",
      statsPanelVisible: true,
    });
    list = new FlightList(asMapApp(mockApp));
    expect(rows()).toHaveLength(0);

    mockApp.flightListVisible = true;
    expect(rows()).toHaveLength(3);

    mockApp.statsPanelVisible = false;
    mockApp.selectedYear = "2024";
    expect(rows()).toHaveLength(3);

    mockApp.statsPanelVisible = true;
    expect(rows()).toHaveLength(1);
  });

  it("brings the first selected flight into view as it opens", () => {
    const seen: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      seen.push(this.querySelector(".flight-btn")!.textContent);
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
      run(0);
      return 0;
    });
    mockApp.flightListVisible = false;
    mockApp.selectedPathIds = new Set([13, 12]);
    expect(seen).toEqual([]);

    mockApp.flightListVisible = true;
    expect(seen).toEqual(["EDDP → EDAQ"]);

    // Open, it stays where it was scrolled to
    mockApp.selectedYear = "2025";
    expect(seen).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it("brings a flight picked on the map into view while it is open", () => {
    const seen: [string, unknown][] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      options,
    ) {
      seen.push([this.querySelector(".flight-btn")!.textContent, options]);
    });
    const nearest = { block: "nearest" };

    mockApp.selectedPathIds = new Set([12]);
    mockApp.selectedPathIds = new Set([12, 11]);
    expect(seen).toEqual([
      ["EDDP → EDAQ", nearest],
      ["EDAQ → EDDP", nearest],
    ]);

    // Not the one that is left, not several at once, and not a rewrite
    mockApp.selectedPathIds = new Set([12]);
    mockApp.selectedPathIds = new Set([12, 11, 13]);
    search("edd");
    header("year").querySelector("button")!.click();
    expect(seen).toHaveLength(2);
    vi.restoreAllMocks();
  });

  describe("tabs", () => {
    const tab = (id: string): HTMLElement => document.getElementById(id)!;

    it("shows the tab the store says, and titles the rail for it", () => {
      // Hidden in the page until the code that runs them is there
      expect(tab("stats-rail-tabs").hidden).toBe(false);
      expect(tab("flights-tab").getAttribute("aria-selected")).toBe("true");
      expect(tab("flights-tab").getAttribute("tabindex")).toBe("0");
      expect(tab("stats-tab").getAttribute("aria-selected")).toBe("false");
      expect(tab("stats-tab").getAttribute("tabindex")).toBe("-1");
      expect(panel().hidden).toBe(false);
      expect(tab("stats-panel").hidden).toBe(true);
      expect(title()).toBe("Flights");

      mockApp.selectedPathIds = new Set([11]);
      mockApp.flightListVisible = false;

      expect(tab("stats-tab").getAttribute("aria-selected")).toBe("true");
      expect(panel().hidden).toBe(true);
      expect(tab("stats-panel").hidden).toBe(false);
      expect(title()).toBe("Statistics of the selection");
    });

    it("switches on a click", () => {
      tab("stats-tab").click();
      expect(mockApp.flightListVisible).toBe(false);

      tab("flights-tab").click();
      expect(mockApp.flightListVisible).toBe(true);
    });

    it("switches and moves the focus with the arrow keys, Home and End", () => {
      const key = (id: string, name: string): void => {
        tab(id).dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true }),
        );
      };

      key("flights-tab", "ArrowLeft");
      expect(mockApp.flightListVisible).toBe(false);
      expect(document.activeElement).toBe(tab("stats-tab"));

      key("stats-tab", "End");
      expect(mockApp.flightListVisible).toBe(true);
      expect(document.activeElement).toBe(tab("flights-tab"));

      key("flights-tab", "Home");
      key("stats-tab", "ArrowRight");
      expect(mockApp.flightListVisible).toBe(true);

      // Past either end, the arrows wrap around to the other tab
      key("flights-tab", "ArrowRight");
      expect(mockApp.flightListVisible).toBe(false);
      expect(document.activeElement).toBe(tab("stats-tab"));
      key("stats-tab", "ArrowLeft");
      expect(mockApp.flightListVisible).toBe(true);
      expect(document.activeElement).toBe(tab("flights-tab"));

      key("flights-tab", "Enter");
      expect(mockApp.flightListVisible).toBe(true);
    });
  });

  it("stops following the store and the page once destroyed", () => {
    list.destroy();

    mockApp.selectedYear = "2024";
    tab("stats-tab").click();

    expect(rows()).toHaveLength(3);
    expect(mockApp.flightListVisible).toBe(true);

    function tab(id: string): HTMLElement {
      return document.getElementById(id)!;
    }
  });
});

describe("the list's rows", () => {
  const paths: PathInfo[] = [
    {
      id: 1,
      aircraft_registration: "D-B",
      max_altitude_ft: 2000,
      landings: 2,
    },
    {
      id: 2,
      aircraft_registration: "D-a",
      max_altitude_ft: 900,
      landings: 0,
    },
    { id: 3, max_altitude_ft: 2000 },
    {
      id: 4,
      aircraft_registration: "D-10",
      aircraft_type: "C172",
      landings: 1,
    },
  ];
  const all = flightRows(paths, new Map([[1, { km: 5 }]]), {});
  const ids = (rows: typeof all): number[] => rows.map((row) => row.path.id);

  it("start in file order with their totals", () => {
    expect(ids(all)).toEqual([1, 2, 3, 4]);
    expect(all[0]!.totals).toEqual({ km: 5 });
    expect(all[1]!.totals).toBeUndefined();
  });

  it("sort stably, in either direction, with the missing ones last", () => {
    expect(ids(sortRows(all, { key: "altitude", descending: false }))).toEqual([
      2, 1, 3, 4,
    ]);
    expect(ids(sortRows(all, { key: "altitude", descending: true }))).toEqual([
      1, 3, 2, 4,
    ]);
    // Text case-insensitively, digits by their value
    expect(ids(sortRows(all, { key: "aircraft", descending: false }))).toEqual([
      4, 2, 1, 3,
    ]);
    // No landing is a figure; a flight without timestamps has none
    expect(ids(sortRows(all, { key: "landings", descending: false }))).toEqual([
      2, 4, 1, 3,
    ]);
    expect(ids(sortRows(all, { key: "landings", descending: true }))).toEqual([
      1, 4, 2, 3,
    ]);
    expect(sortRows(all, null)).toBe(all);
    expect(sortRows(all, { key: "nothing", descending: false })).toBe(all);
  });

  it("match every word of a search", () => {
    expect(ids(searchRows(all, "d-10 c172"))).toEqual([4]);
    expect(ids(searchRows(all, "d-1 c150"))).toEqual([]);
    expect(searchRows(all, "   ")).toBe(all);
  });

  it("find a place as the search of the map does, whatever its letters", () => {
    const rows = flightRows(
      [
        { id: 1, start_airport: "EDAK Großenhain" },
        { id: 2, start_airport: "EKHK Holbæk" },
      ],
      new Map(),
      {},
    );
    expect(ids(searchRows(rows, "grossenhain"))).toEqual([1]);
    expect(ids(searchRows(rows, "GROẞENHAIN"))).toEqual([1]);
    expect(ids(searchRows(rows, "holbaek"))).toEqual([2]);
  });

  it("sort up, then down, then in file order again", () => {
    const up = nextSort(null, "year");
    expect(up).toEqual({ key: "year", descending: false });
    const down = nextSort(up, "year");
    expect(down).toEqual({ key: "year", descending: true });
    expect(nextSort(down, "year")).toBeNull();
    expect(nextSort(down, "time")).toEqual({ key: "time", descending: false });
  });
});

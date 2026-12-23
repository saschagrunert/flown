/**
 * The preload of the year the page opens on (yearPreload.ts), which has to
 * name the year the app then asks for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_FLIGHTS_KEY,
  LOCAL_STATE_KEY,
  STATE_KEY,
} from "../../../flown/frontend/state/localFlags";
import { packShareToken } from "../../../flown/frontend/state/shareTokenPack";
import { SHARE_TOKEN_PARAM } from "../../../flown/frontend/state/urlState";

const YEARS = [2023, 2024, 2025];

/** The files the script preloads on a page opened with `query` */
async function preloaded(query = "", years?: number[]): Promise<string[]> {
  document.head.replaceChildren();
  history.replaceState(null, "", "/" + query);
  window.MAP_CONFIG = {
    bounds: [
      [50, 8],
      [51, 9],
    ],
    dataDir: "data",
    years: years ?? YEARS,
  };
  vi.resetModules();
  await import("../../../flown/frontend/yearPreload");
  return [...document.head.querySelectorAll("link")].map((link) =>
    link.getAttribute("href")!,
  );
}

function save(state: unknown): void {
  localStorage.setItem(STATE_KEY, JSON.stringify(state));
}

const token = (query: string): string =>
  `?${SHARE_TOKEN_PARAM}=${packShareToken(query)}`;

const LATEST = ["data/2025/data.json"];

describe("yearPreload", () => {
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    delete window.MAP_CONFIG;
    localStorage.clear();
    document.head.replaceChildren();
    history.replaceState(null, "", "/");
  });

  it("preloads the latest year for a first visit, as the loader asks for it", async () => {
    expect(await preloaded()).toEqual(LATEST);

    const link = document.head.querySelector("link")!;
    expect(link.rel).toBe("preload");
    expect(link.as).toBe("fetch");
    expect(link.getAttribute("crossorigin")).toBe("");
    // After the page's own scripts and styles, which start the map
    expect(link.getAttribute("fetchpriority")).toBe("low");
  });

  it("preloads the year of a link, and every year for all of them", async () => {
    save({ selectedYear: "2024" });

    expect(await preloaded("?y=2023")).toEqual(["data/2023/data.json"]);
    expect(await preloaded("?y=all")).toEqual([
      "data/2023/data.json",
      "data/2024/data.json",
      "data/2025/data.json",
    ]);
    // A link without a year opens on the latest, not on the saved one
    expect(await preloaded("?a=D-ABCD")).toEqual(LATEST);
  });

  it("reads the year of a shared link's token", async () => {
    save({ selectedYear: "2024" });

    expect(await preloaded(token("y=2023&a=D-ABCD&i=1"))).toEqual([
      "data/2023/data.json",
    ]);
    expect(await preloaded(token("y=all"))).toHaveLength(3);
    expect(await preloaded(token("a=D-ABCD"))).toEqual(LATEST);
    // Cut short: the page opens as for a first visit
    expect(await preloaded(token("y=2023&a=D-ABCD").slice(0, -1))).toEqual(
      LATEST,
    );
  });

  it("preloads the year of the last visit without a link", async () => {
    save({ selectedYear: "2024" });

    expect(await preloaded()).toEqual(["data/2024/data.json"]);
    // Which is no state of the page
    expect(await preloaded("?debug=1")).toEqual(["data/2024/data.json"]);

    // Saved without one (StateManager.forNextVisit), or not a state
    save({ zoom: 9 });
    expect(await preloaded()).toEqual(LATEST);
    save(null);
    expect(await preloaded()).toEqual(LATEST);
    localStorage.setItem(STATE_KEY, "{");
    expect(await preloaded()).toEqual(LATEST);
  });

  it("asks for no year the site does not have", async () => {
    expect(await preloaded("?y=2019")).toEqual(LATEST);
    expect(await preloaded("?y=../../elsewhere")).toEqual(LATEST);
    expect(await preloaded("?y=2024", [])).toEqual([]);
    expect(await preloaded("?y=all", [])).toEqual([]);
  });

  it("preloads nothing for the visitor's own flights, unless a link is shared", async () => {
    localStorage.setItem(LOCAL_FLIGHTS_KEY, "1");
    localStorage.setItem(
      LOCAL_STATE_KEY,
      JSON.stringify({ selectedYear: "2024" }),
    );

    expect(await preloaded()).toEqual([]);
    // The page's own address, not a link to the site's flights (startApp)
    expect(await preloaded("?y=2023")).toEqual([]);
    expect(await preloaded(token("y=2023"))).toEqual(["data/2023/data.json"]);
    expect(await preloaded("?y=2023&i=1")).toEqual(["data/2023/data.json"]);
  });
});

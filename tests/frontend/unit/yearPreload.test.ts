/**
 * The early request for the year the page opens on (yearPreload.ts), which
 * has to be of the year the app then asks for.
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

const fetchMock = vi.fn<typeof fetch>();

/** The two files every page asks for, but one of the visitor's own flights */
const INDEX = ["data/metadata.json", "data/airports.json"];

/**
 * The files of the years the script requests on a page opened with `query`,
 * after the index files
 */
async function preloaded(query = "", years?: number[]): Promise<string[]> {
  fetchMock.mockClear();
  delete window.earlyFiles;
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
  const asked = fetchMock.mock.calls.map(([url]) => url as string);
  // What the loader finds is what was asked for
  expect(Object.keys(window.earlyFiles ?? {})).toEqual(asked);
  if (asked.length === 0) return asked;
  expect(asked.slice(0, INDEX.length)).toEqual(INDEX);
  return asked.slice(INDEX.length);
}

function save(state: unknown): void {
  localStorage.setItem(STATE_KEY, JSON.stringify(state));
}

const token = (query: string): string =>
  `?${SHARE_TOKEN_PARAM}=${packShareToken(query)}`;

const LATEST = ["data/2025/data.json"];

describe("yearPreload", () => {
  beforeEach(() => {
    localStorage.clear();
    fetchMock
      .mockReset()
      .mockImplementation(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    delete window.MAP_CONFIG;
    delete window.earlyFiles;
    localStorage.clear();
    history.replaceState(null, "", "/");
  });

  it("requests the latest year for a first visit, and leaves it to the loader", async () => {
    const answer = new Response("{}");
    fetchMock.mockResolvedValue(answer);
    expect(await preloaded()).toEqual(LATEST);

    const { response, controller } = window.earlyFiles![LATEST[0]!]!;
    expect(await response).toBe(answer);
    const init = fetchMock.mock.calls.at(-1)![1]!;
    // The loader ends it with its own timeouts
    expect(init.signal).toBe(controller.signal);
    // Not after the modules and among the tiles of the map
    expect(init.priority).toBe("high");
    // No preload, which WebKit does not hand to a fetch while it arrives
    expect(document.querySelector("link")).toBeNull();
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

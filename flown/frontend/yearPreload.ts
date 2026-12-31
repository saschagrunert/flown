/**
 * Entry point of yearPreload.bundle.js, a classic script the page runs right
 * after map_config.js: request the two index files, and the file of the year
 * the page opens on.
 *
 * The app asks for them only once MapLibre and its own modules have
 * loaded, seconds later on a slow line. A preload written into the page could
 * only name the latest year, which a link or the last visit may not open on:
 * the page then downloaded a year nobody saw ahead of the one it needed.
 *
 * The requests are made here and left on the window (`earlyFiles`), where
 * the loader takes them (services/dataLoader.ts). They are no
 * `<link rel="preload">`: WebKit does not hand one that is still arriving to
 * a later fetch of the same URL, but asks for the file again, and on the
 * slow lines this is for the visitor paid for it twice.
 *
 * Which year that is follows StateManager.loadState, and startApp for a
 * shared link and the visitor's own flights. A guess that is wrong costs a
 * download and nothing else: the app still decides what it shows. Hence
 * the short cuts: it takes a link with any parameter of the state for one
 * that carries a state, and does not check the other values.
 */
import type { MapConfig } from "./mapApp";
import { flightsKey, LOCAL_FLIGHTS_KEY, STATE_KEY } from "./state/localFlags";
import { LINK_ORDER, shareTokenYear } from "./state/shareToken";
import { SHARE_INTRO_PARAM, SHARE_TOKEN_PARAM } from "./state/urlState";
import { storedFlag } from "./utils/storedFlag";

/**
 * Request `url`, for the loader to take. The browser reads the body to its
 * end meanwhile, whether or not anybody does.
 */
function requestEarly(url: string): void {
  const controller = new AbortController();
  // High: the app asks for the file as soon as it runs. At the low priority
  // it had before, it came after the modules, among the tiles of the map.
  const response = fetch(url, { priority: "high", signal: controller.signal });
  // A failure is met by the loader, which asks again
  response.catch(() => {});
  (window.earlyFiles ??= {})[url] = { response, controller };
}

/** The year of the state the last visit saved, if it has one */
function savedYear(): unknown {
  try {
    const saved = localStorage.getItem(flightsKey(STATE_KEY, false));
    return (JSON.parse(saved ?? "{}") as { selectedYear?: unknown } | null)
      ?.selectedYear;
  } catch {
    // No storage, or not a state: the page opens as for a first visit
    return undefined;
  }
}

function preload({ dataDir, years = [] }: MapConfig): void {
  const link = new URLSearchParams(location.search);
  const token = link.get(SHARE_TOKEN_PARAM);
  // The visitor's own flights come from the browser (startApp)
  if (
    token === null &&
    !link.has(SHARE_INTRO_PARAM) &&
    storedFlag(LOCAL_FLIGHTS_KEY)
  ) {
    return;
  }
  requestEarly(`${dataDir}/metadata.json`);
  requestEarly(`${dataDir}/airports.json`);
  const year =
    token !== null
      ? shareTokenYear(token)
      : LINK_ORDER.some((name) => link.has(name))
        ? link.get("y")
        : savedYear();
  // Only years the site has, whatever a link says; the latest is what the
  // app shows in place of any other
  const named = years.filter((known) => year === "all" || year === `${known}`);
  for (const shown of named.length > 0 ? named : years.slice(-1)) {
    requestEarly(`${dataDir}/${shown}/data.json`);
  }
}

if (window.MAP_CONFIG) preload(window.MAP_CONFIG);

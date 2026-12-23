/**
 * Entry point of yearPreload.bundle.js, a classic script the page runs right
 * after map_config.js: preload the file of the year the page opens on.
 *
 * The app asks for that file only once MapLibre and its own modules have
 * loaded and the map has its style, seconds later on a slow line. A preload
 * written into the page can only name the latest year, which a link or the
 * last visit may not open on: the page then downloaded a year nobody saw
 * ahead of the one it needed.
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

function preloadYear({ dataDir, years = [] }: MapConfig): void {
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
    const preload = document.createElement("link");
    preload.rel = "preload";
    preload.as = "fetch";
    // Makes it the request the loader's fetch of the same URL is
    preload.crossOrigin = "";
    // Low: the page's own scripts and styles decide when the map starts,
    // and the year file is only read once they have run
    preload.setAttribute("fetchpriority", "low");
    preload.href = `${dataDir}/${shown}/data.json`;
    document.head.append(preload);
  }
}

if (window.MAP_CONFIG) preloadYear(window.MAP_CONFIG);

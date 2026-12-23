/**
 * The short link Copy link hands on: the view in a token, on the page of the
 * site whose link preview shows what the view does. Part of the extras
 * bundle, as the token's code is.
 */
import type { MapApp } from "../mapApp";
import type { SavedState } from "../types";
import { datasetIndex } from "../calculations/datasetIndex";
import { packShareToken } from "../state/shareTokenPack";
import { SHARE_TOKEN_PARAM } from "../state/urlState";

/**
 * The page a view has among those the build writes for link previews
 * (flown/previews.py), relative to the map: the one of a flight selected
 * alone, unless the data has no such flight, or of a year with all its
 * flights. The map itself for any other view.
 */
function previewPage(app: MapApp, state: SavedState): string {
  const { selectedPathIds: ids = [], selectedYear: year = "all" } = state;
  const [id] = ids;
  if (id === undefined) {
    const all = (state.selectedAircraft ?? "all") === "all";
    return all && year !== "all" ? `y/${year}.html` : "";
  }
  const data = app.currentData;
  return ids.length === 1 && data && datasetIndex(data).pathInfoById.has(id)
    ? `f/${id.toString(36)}.html`
    : "";
}

/**
 * The link to `state`, whose query is `query`, on the map at `root`. Its
 * page passes the token on to the map, and nothing else: null where the
 * token has no room for the query, which takes the long link to the map.
 */
export function packedLink(
  app: MapApp,
  state: SavedState,
  query: string,
  root: string,
): string | null {
  const token = packShareToken(query);
  if (!token) return null;
  const page = previewPage(app, state);
  const address = page ? new URL(page, root).href : root;
  return `${address}?${SHARE_TOKEN_PARAM}=${token}`;
}

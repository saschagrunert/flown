/**
 * What is said when the tiles of a layer the visitor turned on never come:
 * a content blocker or a company network blocks the host, or it is down.
 * The switch stayed lit over a map that had not changed, and only the
 * browser's console knew why.
 */
import type { Map as MapLibreMap, MapSourceDataEvent } from "maplibre-gl";
import type { MapApp } from "../mapApp";
import { MAP_SOURCES } from "../utils/constants";
import { hasLostContext } from "../utils/mapHelpers";
import { dismissToast, showToast } from "../utils/toast";

/** The sources with a host of their own, the switch of each and its name */
const SWITCHED = [
  [MAP_SOURCES.satellite, "satelliteVisible", "satellite imagery"],
  [MAP_SOURCES.aviation, "aviationVisible", "aviation charts"],
  [MAP_SOURCES.terrain, "threeDVisible", "relief"],
] as const;

/**
 * How many tiles have to fail before anything is said, with none loaded: a
 * tile missing here and there is a hole and nothing more
 */
export const FAILURES_TO_SAY = 3;

/**
 * Say once each time a layer is turned on that its tiles cannot be loaded,
 * with a Retry. MapLibre reports no error for a tile the server does not
 * have (404), as for an area without aviation charts.
 */
export function followTileFailures(app: MapApp, map: MapLibreMap): void {
  for (const [source, key, name] of SWITCHED) {
    const message = `The ${name} could not be loaded`;
    /** The tiles that failed; Infinity once one has loaded */
    let failures = 0;
    const count = (from: number): void => {
      failures = from;
      dismissToast(message);
    };
    app.store.subscribe(key, () => count(0));
    const failed = map.on("error", (event) => {
      if ((event as { sourceId?: string }).sourceId !== source) return;
      if (!app[key] || ++failures !== FAILURES_TO_SAY) return;
      showToast(message, "info", {
        label: "Retry",
        run: () => {
          if (hasLostContext(map)) return false;
          failures = 0;
          map.refreshTiles(source);
          return true;
        },
      });
    });
    const loaded = map.on("sourcedata", (event: MapSourceDataEvent) => {
      if (event.sourceId !== source || failures === Infinity) return;
      const tile = event.tile as { state?: string } | undefined;
      if (tile?.state === "loaded") count(Infinity);
    });
    app.signal.addEventListener("abort", () => {
      failed.unsubscribe();
      loaded.unsubscribe();
    });
  }
}

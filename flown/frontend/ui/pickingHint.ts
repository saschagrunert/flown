/**
 * What a click on a flight says while the map has none to pick.
 *
 * The start view draws a line along every flight, and flights are picked on
 * the map in a colour layer alone (LayerManager.hitTest): the first thing
 * someone tries, a click on a route, did nothing and said nothing. It says
 * how now, once in a visit, with the switch it names as a button. In the
 * extras bundle, which every page fetches once it has a moment: a click
 * before that goes without it.
 */
import type { Point } from "maplibre-gl";
import type { MapApp } from "../mapApp";
import type { pixelDistance } from "./pathHover";
import { datasetIndex } from "../calculations/datasetIndex";
import { findNearestSegment } from "../features/layers";
import { dismissToast, showToast } from "../utils/toast";

export const PICKING_HINT = "Turn on Altitude to pick flights on the map";

/**
 * How near a flight a click counts as one on it (px): as far around as under
 * a finger, as the lines over the heat run along a curve through the fixes
 */
const REACH_PX = 12;

/** The apps that have said it in this visit */
const said = new WeakSet<MapApp>();

/**
 * A click at `point` hit no flight. Nothing is said in the 3D view, whose
 * cloud a click reads, nor in share mode, which picks nothing.
 * @param distanceTo - pixelDistance of ui/pathHover.ts, handed over by the
 *   app: imported, it would take that module out of the app's bundle
 */
export function hintAtPicking(
  app: MapApp,
  point: Point,
  distanceTo: typeof pixelDistance,
): void {
  const { map, currentData } = app;
  if (
    said.has(app) ||
    !map ||
    !currentData ||
    !app.heatmapVisible ||
    app.altitudeVisible ||
    app.airspeedVisible ||
    app.threeDVisible ||
    app.isolateSelection
  ) {
    return;
  }
  const { lat, lng } = map.unproject(point);
  const near = findNearestSegment(
    datasetIndex(currentData)
      .filter(app.selectedYear, app.selectedAircraft)
      .segments(),
    lat,
    lng,
  );
  if (!near || distanceTo(map, point, lng, near.coords) > REACH_PX) return;
  said.add(app);
  // A toast with a button stays: it goes with the view it was said of
  const over = new AbortController();
  app.store.subscribeKeys(
    [
      "altitudeVisible",
      "airspeedVisible",
      "threeDVisible",
      "isolateSelection",
      "replayActive",
      "tourView",
    ],
    () => {
      over.abort();
      dismissToast(PICKING_HINT);
    },
    { signal: over.signal },
  );
  showToast(PICKING_HINT, "info", {
    label: "Altitude",
    run: () => {
      // Not under Wrapped, which holds the map: the toast stays for after
      if (app.mapHeld) return false;
      app.uiToggles.toggleAltitude();
      return true;
    },
  });
}

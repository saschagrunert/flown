/**
 * The classes of MapLibre the app creates, from one module.
 *
 * MapLibre is not bundled: the build points "maplibre-gl" at the vendored
 * module (maplibreVendorPlugin in build.js), and esbuild writes an import of
 * it for each module that imports a value from it, so a chunk would carry
 * several, with the same class in more than one. Importing the values from
 * here leaves one, and the lazy bundles take theirs from the app's chunk.
 * Types still come from "maplibre-gl" itself; the unit tests mock that
 * module, which this one passes on as it is.
 */
export {
  AttributionControl,
  LngLat,
  Map,
  Marker,
  Point,
  Popup,
} from "maplibre-gl";

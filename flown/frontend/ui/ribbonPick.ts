/**
 * Ribbon pick - how near a point of the map is to a ribbon as it is drawn
 *
 * The 3D view draws a flight as ribbons in the air, and what is under the
 * pointer there is not what is on the ground under it. MapLibre finds the
 * ribbons around a point, but not which of them is on top once the relief
 * raises them: its query places every extrusion at sea level (6.22), and
 * names the wrong one of two flights, or none, over hills. So each ribbon
 * it finds is placed here as the map draws it: its quads from their base to
 * their top, over the relief under the middle of each, seen in perspective.
 * PathHover (ui/pathHover.ts) takes the nearest to the pointer, and of
 * those it is on, the nearest to the camera. It comes with the feature
 * bundle, as the ribbons do.
 */
import type { Map as MapLibreMap, MapGeoJSONFeature, Point } from "maplibre-gl";
import {
  DEGREES_TO_RADIANS,
  focalLengthPx,
  metresPerPixel,
  TILE_SIZE_PX,
} from "../utils/geometry";
import { mapSize, unwrapLng, type LngLatTuple } from "../utils/mapHelpers";
import { mercatorX, mercatorY } from "../utils/mercator";
import { isNearer, type NearRibbon } from "./pathHover";

/** A point as the map draws it, and how far in front of the camera it is */
type Drawn = readonly [x: number, y: number, depth: number];

/**
 * Where the map draws a place `metres` above sea level, exaggerated as the
 * relief is: MapLibre's camera, which looks at the middle of the map at the
 * height of the ground there. Its own `project` knows no height but the
 * ground's.
 */
function camera(
  map: MapLibreMap,
): (lng: number, lat: number, metres: number) => Drawn {
  const { width, height } = mapSize(map);
  const { top = 0, right = 0, bottom = 0, left = 0 } = map.getPadding();
  const middleX = (width + left - right) / 2;
  const middleY = (height + top - bottom) / 2;
  const { lng: lng0, lat: lat0 } = map.getCenter();
  const zoom = map.getZoom();
  const world = TILE_SIZE_PX * 2 ** zoom;
  const cosLat0 = Math.cos(lat0 * DEGREES_TO_RADIANS);
  const sinLat0 = Math.sin(lat0 * DEGREES_TO_RADIANS);
  const x0 = mercatorX(lng0);
  const y0 = mercatorY(lat0);
  // MapLibre scales every height by the metres of a pixel at the centre
  const pxPerMetre = 1 / (metresPerPixel(zoom) * cosLat0);
  const ground = map.getCenterElevation();
  const fov = map.getVerticalFieldOfView() * DEGREES_TO_RADIANS;
  const distance = focalLengthPx(height, fov);
  const pitch = map.getPitch() * DEGREES_TO_RADIANS;
  const bearing = map.getBearing() * DEGREES_TO_RADIANS;
  const [sinP, cosP] = [Math.sin(pitch), Math.cos(pitch)];
  const [sinB, cosB] = [Math.sin(bearing), Math.cos(bearing)];
  // The globe is as large as the flat map is scaled at the centre, and
  // the ground falls away from there
  const radius =
    map.getProjection()?.type === "globe"
      ? world / (2 * Math.PI * cosLat0)
      : null;

  return (lng, lat, metres) => {
    let up = (metres - ground) * pxPerMetre;
    let east: number;
    let north: number;
    if (radius === null) {
      east = (mercatorX(lng) - x0) * world;
      north = (y0 - mercatorY(lat)) * world;
    } else {
      const turn = (lng - lng0) * DEGREES_TO_RADIANS;
      const cosLat = Math.cos(lat * DEGREES_TO_RADIANS);
      const sinLat = Math.sin(lat * DEGREES_TO_RADIANS);
      const from = radius + up;
      east = from * cosLat * Math.sin(turn);
      north = from * (sinLat * cosLat0 - cosLat * sinLat0 * Math.cos(turn));
      up =
        from * (sinLat * sinLat0 + cosLat * cosLat0 * Math.cos(turn)) - radius;
    }
    const across = east * cosB - north * sinB;
    const ahead = east * sinB + north * cosB;
    const depth = distance + ahead * sinP - up * cosP;
    const scale = distance / depth;
    return [
      middleX + across * scale,
      middleY - (ahead * cosP + up * sinP) * scale,
      depth,
    ];
  };
}

/** How far `point` is from the edge from `a` to `b`, and how far along it */
function toEdge(
  point: Point,
  a: Drawn,
  b: Drawn,
): { distance: number; t: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const along = (point.x - a[0]) * dx + (point.y - a[1]) * dy;
  const t = lengthSquared && Math.max(0, Math.min(1, along / lengthSquared));
  return {
    distance: Math.hypot(point.x - a[0] - t * dx, point.y - a[1] - t * dy),
    t,
  };
}

/** How far `point` is from a face with these corners, 0 on it */
function toFace(point: Point, corners: readonly Drawn[]): number {
  let distance = Infinity;
  let inside = false;
  let a = corners[corners.length - 1]!;
  for (const b of corners) {
    if (
      a[1] > point.y !== b[1] > point.y &&
      point.x < a[0] + ((b[0] - a[0]) * (point.y - a[1])) / (b[1] - a[1])
    ) {
      inside = !inside;
    }
    distance = Math.min(distance, toEdge(point, a, b).distance);
    a = b;
  }
  return inside ? 0 : distance;
}

/**
 * What tells how near a point of the map is to the ribbon of a feature the
 * map found around it, for the view the map has now (see
 * RunsOnLayer.ribbon)
 */
export function ribbonsNear(
  map: MapLibreMap,
): (
  feature: MapGeoJSONFeature,
  point: Point,
  pointerLng: number,
) => NearRibbon | null {
  const draw = camera(map);
  const relief = map.getTerrain() !== null;
  return (feature, point, pointerLng) => {
    const { geometry } = feature;
    const polygons =
      geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : geometry.type === "Polygon"
          ? [geometry.coordinates]
          : [];
    // Worked out for this feature, with the exaggeration it is drawn at
    const paint = (feature.layer.paint ?? {}) as Record<string, number>;
    const base = paint["fill-extrusion-base"] ?? 0;
    const height = paint["fill-extrusion-height"] ?? 0;
    let best: Omit<NearRibbon, "at"> | null = null;
    let quad: { ring: LngLatTuple[]; top: Drawn[] } | null = null;
    for (const [outline] of polygons) {
      // The last corner is the first again
      const ring = (outline ?? []).slice(1) as LngLatTuple[];
      if (ring.length < 3) continue;
      let lng = 0;
      let lat = 0;
      for (const corner of ring) {
        lng += corner[0] / ring.length;
        lat += corner[1] / ring.length;
      }
      // The map raises a polygon as a whole, by the relief at its middle
      const under = relief ? (map.queryTerrainElevation([lng, lat]) ?? 0) : 0;
      // In the copy of the world the pointer is in
      const turn = unwrapLng(lng, pointerLng) - lng;
      const lift = (metres: number): Drawn[] =>
        ring.map((corner) => draw(corner[0] + turn, corner[1], under + metres));
      const top = lift(height);
      const foot = lift(base);
      // Behind the camera nothing is drawn
      if (top.some((at) => at[2] <= 0) || foot.some((at) => at[2] <= 0)) {
        continue;
      }
      const faces = [top];
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        faces.push([top[i]!, top[j]!, foot[j]!, foot[i]!]);
      }
      for (const face of faces) {
        const near = {
          distance: toFace(point, face),
          depth: face.reduce((sum, at) => sum + at[2], 0) / face.length,
        };
        if (!isNearer(near, best)) continue;
        best = near;
        quad = { ring, top };
      }
    }
    return best && quad && { ...best, at: placeAlong(point, quad) };
  };
}

/**
 * The place on the ground under the part of a quad nearest to `point`: along
 * its longest edge, which runs with the flight
 */
function placeAlong(
  point: Point,
  { ring, top }: { ring: readonly LngLatTuple[]; top: readonly Drawn[] },
): LngLatTuple {
  let longest = -1;
  let from = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length > longest) [longest, from] = [length, i];
  });
  const to = (from + 1) % ring.length;
  const { t } = toEdge(point, top[from]!, top[to]!);
  const [a, b] = [ring[from]!, ring[to]!];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * The altitude profile of one flight: what ui/flightProfile.ts draws, and
 * the figures of its stats row.
 *
 * The profile runs along the flight's time where it has one, and along the
 * distance flown where it has none. Each point is where a segment starts,
 * at its time (or the distance), as the replay reads it (see
 * ReplayRenderer.placeAirplane). A segment's altitude and the ground of it
 * are those at its end, so a point has the ones of the segment before it, the
 * first point its own, and the ones of the last segment are where the flight
 * ends (ProfileLeg.end).
 */
import { heightsAboveGround, segmentDistance } from "./statistics";
import { calculateDistance, type Coordinate } from "../utils/geometry";
import type { PathInfo, PathSegment } from "../types";

/**
 * How far around each field the en-route figures leave the flight out, in
 * km: the climb-out, the circuit's turns and the approach are low on
 * purpose. An approach of 3 degrees comes down through 1,400 ft there; at 2
 * km, at 340 ft, the approach was the lowest of nearly every flight.
 */
export const FIELD_RADIUS_KM = 8;

/** Height above the ground below which the flight counts as low, in feet */
export const LOW_HEIGHT_FT = 1000;

/**
 * About FIELD_RADIUS_KM in degrees of latitude and more: a field further
 * off than this in latitude is not measured at all
 */
const FIELD_RADIUS_DEG = 0.08;

/**
 * Height above the ground below which a flight that came down at a field
 * without a marker is taken to be at it, in feet: a touchdown is within 60
 * ft of the ground (flown/landings.py), and the elevation model has an error
 */
const TOUCHDOWN_FT = 100;

/**
 * Whether the build found a flight at a field that `codes`, the ICAO codes
 * of the site's airports, may not name: a touchdown at another one, or a
 * go-around, which comes without its field
 */
export function cameDownUnmarked(
  path: PathInfo,
  codes: ReadonlySet<string | undefined>,
): boolean {
  return (
    !!path.go_arounds ||
    !!path.touchdowns?.some(([airport]) => !codes.has(airport))
  );
}

/** A flight of a profile */
export interface ProfileLeg {
  /** Its first and its last segment in the profile */
  first: number;
  last: number;
  /** Where along x its last segment ends, and the flight with it */
  end: number;
  /** The altitude there, and the ground */
  endAltitudeFt: number;
  endGroundFt: number;
  /** Whether it has times, and can be replayed */
  timed: boolean;
}

export interface FlightProfile {
  /** The flight's segments, in the order they were flown */
  segments: readonly PathSegment[];
  /** The flight, or each of several one after another (joinProfiles) */
  legs: readonly ProfileLeg[];
  /** Whether `x` is seconds into the flight, rather than km along it */
  timed: boolean;
  /** Where each segment starts: its time, or the km flown before it */
  x: Float64Array;
  /** The altitude there */
  altitudeFt: Float64Array;
  /** The ground there, see heightsAboveGround */
  groundFt: Float64Array;
  /**
   * Whether the ground is the terrain under the flight (so heights over it
   * are AGL), not the level of its field
   */
  fromTerrain: boolean;
  maxAltitudeFt: number;
  /**
   * Lowest height above the ground further than FIELD_RADIUS_KM from every
   * field, null for a flight that never got that far
   */
  lowestEnRouteFt: number | null;
  /**
   * Seconds spent below LOW_HEIGHT_FT above the ground that far from every
   * field; null for a flight without times
   */
  lowSeconds: number | null;
}

/**
 * The profile of one flight's `segments`, in the order they were flown.
 * `fields` are the airfields around which the en-route figures leave the
 * flight out; the flight's own first and last point count as fields too,
 * for an airfield the site has no marker for. `unmarked` says that the
 * flight came down at some such field on the way as well
 * (cameDownUnmarked), whose place no file has: it is where the flight is
 * less than TOUCHDOWN_FT up. `maxAltitudeFt` is the exact
 * highest altitude where the export carries one (the segments' altitudes
 * are rounded). Null for a flight of fewer than two segments.
 */
export function flightProfile(
  segments: readonly PathSegment[],
  fields: readonly Coordinate[],
  maxAltitudeFt?: number,
  unmarked = false,
): FlightProfile | null {
  const count = segments.length;
  if (count < 2) return null;
  const first = segments[0]!;
  const last = segments[count - 1]!;
  const timed =
    segments.every((segment) => segment.time !== undefined) &&
    last.time! > first.time!;
  const heights = heightsAboveGround(segments as PathSegment[]);
  const x = new Float64Array(count);
  const altitudeFt = new Float64Array(count);
  const groundFt = new Float64Array(count);
  let endAltitudeFt = 0;
  let endGroundFt = 0;
  const places = [first.coords[0], last.coords[1], ...fields];
  if (unmarked) {
    for (const segment of segments) {
      const place = segment.coords[1];
      if (
        heights.heightFt(segment, segment.altitude_ft) < TOUCHDOWN_FT &&
        enRoute(place, places)
      ) {
        places.push(place);
      }
    }
  }
  let highest = -Infinity;
  let lowest = Infinity;
  let lowSeconds = 0;
  let along = 0;
  for (let i = 0; i < count; i++) {
    const segment = segments[i]!;
    const altitude = segment.altitude_ft;
    const height = heights.heightFt(segment, altitude);
    x[i] = timed ? segment.time! : along;
    along += segmentDistance(segment);
    endAltitudeFt = altitude;
    endGroundFt = altitude - height;
    if (i === 0) {
      altitudeFt[0] = endAltitudeFt;
      groundFt[0] = endGroundFt;
    }
    // Past the last segment there is no point, and the array drops it
    altitudeFt[i + 1] = endAltitudeFt;
    groundFt[i + 1] = endGroundFt;
    if (altitude > highest) highest = altitude;
    if (!enRoute(segment.coords[1], places)) continue;
    if (height < lowest) lowest = height;
    const next = segments[i + 1];
    if (timed && next && height < LOW_HEIGHT_FT) {
      lowSeconds += next.time! - segment.time!;
    }
  }
  return {
    segments,
    legs: [
      {
        first: 0,
        last: count - 1,
        // Older exports have no logged end
        end: timed ? (last.end_time ?? last.time!) : along,
        endAltitudeFt,
        endGroundFt,
        timed,
      },
    ],
    timed,
    x,
    altitudeFt,
    groundFt,
    fromTerrain: heights.fromTerrain,
    maxAltitudeFt: maxAltitudeFt ?? highest,
    // A height a little below the ground is the elevation model's error
    lowestEnRouteFt: lowest === Infinity ? null : Math.max(0, lowest),
    lowSeconds: timed ? lowSeconds : null,
  };
}

/** Whether `point` is further than FIELD_RADIUS_KM from every place */
function enRoute(point: Coordinate, places: readonly Coordinate[]): boolean {
  for (const place of places) {
    if (
      Math.abs(place[0] - point[0]) < FIELD_RADIUS_DEG &&
      calculateDistance(place, point) <= FIELD_RADIUS_KM
    ) {
      return false;
    }
  }
  return true;
}

/** A point of the profile: in segment `index`, `fraction` of the way on */
export interface ProfilePoint {
  index: number;
  fraction: number;
}

/**
 * The point where `valueOf`, which grows with the index over `count`
 * segments, reaches `value`: the last segment that starts at or before it,
 * and how far on to the start of the next one, or for the last one to its
 * end, which `valueOf` gives for `count`. Clamped to the ends.
 */
export function locate(
  count: number,
  valueOf: (index: number) => number,
  value: number,
): ProfilePoint {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (valueOf(mid) <= value) lo = mid;
    else hi = mid - 1;
  }
  const start = valueOf(lo);
  const span = valueOf(lo + 1) - start;
  // The last segment may end where it starts
  const fraction = span > 0 ? (value - start) / span : 0;
  return { index: lo, fraction: Math.min(1, Math.max(0, fraction)) };
}

/** The value `valueOf` has at a point, between two segments' starts */
export function valueAt(
  valueOf: (index: number) => number,
  { index, fraction }: ProfilePoint,
): number {
  const start = valueOf(index);
  return start + (valueOf(index + 1) - start) * fraction;
}

/**
 * The flights `pathIds` in the order of the flight files: by year, and
 * within a year in the order `pathInfo` lists them, which is the order the
 * files were read in. The profile and the replay of several flights go by
 * it, and never by a date or an hour (see doc/privacy.md).
 */
export function flightOrder(
  pathInfo: readonly PathInfo[],
  pathIds: ReadonlySet<number>,
): number[] {
  // A stable sort: within a year, the order of the files stays
  return pathInfo
    .filter((path) => pathIds.has(path.id))
    .sort((a, b) => (a.year ?? 0) - (b.year ?? 0))
    .map((path) => path.id);
}

/** Share of the flights' own span the gap between two of them takes */
export const LEG_GAP_SHARE = 0.03;

/**
 * The profiles `parts` of several flights as one, each after the one
 * before with a gap of LEG_GAP_SHARE of all their spans between them: a
 * gap of the same width each time rather than the time on the ground,
 * which would say how the day went. It runs along the time where every
 * flight has times, and along the distance flown otherwise, each flight
 * from 0. The figures are those of all of them: the highest altitude, the
 * lowest height en route, and the time spent low added up.
 */
export function joinProfiles(parts: readonly FlightProfile[]): FlightProfile {
  const timed = parts.every((part) => part.timed);
  // Each flight's own x, from 0: its seconds, or the km flown; its end last
  const spans = parts.map((part) => {
    const count = part.x.length;
    const own = new Float64Array(count + 1);
    let along = 0;
    part.segments.forEach((segment, i) => {
      own[i] = timed ? part.x[i]! - part.x[0]! : along;
      along += segmentDistance(segment);
    });
    own[count] = timed ? part.legs[0]!.end - part.x[0]! : along;
    return own;
  });
  const total = spans.reduce((sum, own) => sum + own[own.length - 1]!, 0);
  const gap = (total || 1) * LEG_GAP_SHARE;
  const count = spans.reduce((sum, own) => sum + own.length - 1, 0);
  const x = new Float64Array(count);
  const altitudeFt = new Float64Array(count);
  const groundFt = new Float64Array(count);
  // Not pushed with a spread: a call takes some 125,000 arguments at most,
  // and a long flight logged every second comes close on its own
  const segments = parts.flatMap((part) => part.segments);
  const legs: ProfileLeg[] = [];
  let lowest: number | null = null;
  let start = 0;
  let first = 0;
  parts.forEach((part, k) => {
    const own = spans[k]!;
    const end = start + own[own.length - 1]!;
    part.x.forEach((_, i) => (x[first + i] = start + own[i]!));
    altitudeFt.set(part.altitudeFt, first);
    groundFt.set(part.groundFt, first);
    const next = first + part.segments.length;
    legs.push({ ...part.legs[0]!, first, last: next - 1, end });
    first = next;
    start = end + gap;
    const low = part.lowestEnRouteFt;
    if (low !== null && (lowest === null || low < lowest)) lowest = low;
  });
  return {
    segments,
    legs,
    timed,
    x,
    altitudeFt,
    groundFt,
    fromTerrain: parts.every((part) => part.fromTerrain),
    maxAltitudeFt: Math.max(...parts.map((part) => part.maxAltitudeFt)),
    lowestEnRouteFt: lowest,
    lowSeconds: timed
      ? parts.reduce((sum, part) => sum + part.lowSeconds!, 0)
      : null,
  };
}

/**
 * The point of a profile where its x reaches `value`: of several flights
 * the nearer end of the two around it where it is in the gap between them,
 * which has no flight to read
 */
export function locateOnLegs(
  { x, legs }: Pick<FlightProfile, "x" | "legs">,
  value: number,
): ProfilePoint {
  let k = 0;
  while (legs[k + 1] && x[legs[k + 1]!.first]! - value < value - legs[k]!.end) {
    k++;
  }
  const { first, last, end } = legs[k]!;
  const count = last - first + 1;
  const point = locate(count, (i) => (i < count ? x[first + i]! : end), value);
  return { index: first + point.index, fraction: point.fraction };
}

/**
 * The flights as the films of the story draw them (ui/filmRenderer.ts):
 * the fixes of each with the seconds into its flight, what of them is
 * traffic at one airfield, and both laid on a plane around the home base as
 * smooth, evenly spaced points.
 */
import type { PathInfo, PathSegment } from "../types";
import { FEET_TO_METERS } from "../utils/constants";
import {
  DEGREES_TO_RADIANS,
  EARTH_CIRCUMFERENCE_M,
  METRES_PER_DEGREE,
  turnOf,
  type Coordinate,
} from "../utils/geometry";
import { segmentSeconds } from "./heatLines";

/** A fix of a flight */
export interface FilmFix {
  lat: number;
  lng: number;
  /** Feet above sea level */
  ft: number;
  /** Feet of the ground under it; undefined where the build knows none */
  groundFt: number | undefined;
  /** Seconds into the flight */
  s: number;
  knots: number;
}

/** A break in the log is no longer than this, as in flightClock.ts */
const MAX_STEP_S = 600;

/**
 * The fixes of every flight of `paths` that has a clock, by its id: one
 * without times and speeds has nothing to be played by. A segment carries
 * what belongs to its end, so the first fix takes what the first segment
 * has.
 */
export function filmTracks(
  paths: readonly PathInfo[],
  segments: readonly PathSegment[],
): Map<number, FilmFix[]> {
  const wanted = new Set(paths.map(({ id }) => id));
  const tracks = new Map<number, FilmFix[]>();
  segments.forEach((segment, index) => {
    const { path_id: id, coords } = segment;
    if (!wanted.has(id)) return;
    const fix = ([lat, lng]: Coordinate, s: number): FilmFix => ({
      lat,
      lng,
      ft: segment.altitude_ft,
      groundFt: segment.ground_ft,
      s,
      knots: segment.groundspeed_knots,
    });
    let track = tracks.get(id);
    if (!track) tracks.set(id, (track = [fix(coords[0], 0)]));
    const from = track.at(-1)?.s ?? 0;
    const spent = segmentSeconds(segment, segments[index + 1], MAX_STEP_S);
    track.push(fix(coords[1], from + spent));
  });
  for (const [id, track] of tracks) {
    if ((track.at(-1)?.s ?? 0) < 1) tracks.delete(id);
  }
  return tracks;
}

/** Over the field: this near its middle, and this low above it */
const FIELD_KM = 1.3;
const FIELD_FT = 250;
/** Away from the field for less than this (s) is a bump in the log */
const AWAY_S = 100;
/** A round is over by then (s) */
const ROUND_S = 700;
/** and never goes this far from it, which a flight to the next one does */
const ROUND_KM = 9;
/** A departure is followed out to here, and an arrival from here */
export const TRAFFIC_KM = 14;
/**
 * and for no longer than this (s): one that stays within that distance, for
 * its airwork say, is away for hours, and the clock of the film would run
 * as fast as the longest track needs
 */
const TRAFFIC_S = 900;
/** Slower than this over the field an airplane taxies, or stands */
const TAXI_KNOTS = 28;
/**
 * A film plays the taxiing this fast (m/s), whatever it took: an airplane
 * stands for minutes before it takes off, which is no picture
 */
const TAXI_MS = 10;
/** A fix of the taxiing this near the last one (km) is the noise of GPS */
const TAXI_STEP_KM = 0.006;

/**
 * The lowest a flight was over the field is the ground there where it is
 * this near the field's elevation (ft), which altimeters are; otherwise the
 * flight passed overhead
 */
const FIELD_LEEWAY_FT = 500;

/** Kilometres between a fix and a place near it */
function kmFrom(fix: FilmFix, [lat, lng]: Coordinate): number {
  return (
    Math.hypot(
      fix.lat - lat,
      turnOf(lng, fix.lng) * Math.cos(lat * DEGREES_TO_RADIANS),
    ) *
    (METRES_PER_DEGREE / 1000)
  );
}

/** What was flown at an airfield, and how often each */
export interface FieldTraffic {
  /** In the order flown, each with its clock from 0 */
  tracks: FilmFix[][];
  /** Those of `tracks` that are rounds */
  rounds: FilmFix[][];
  departures: number;
  arrivals: number;
}

/**
 * The traffic of `flights` at the airfield `at`: what each did between one
 * time low over it and the next, whether the wheels touched the runway or
 * not. Back soon and never far is a round. Of anything else the way out is
 * a departure and the way back in an arrival, as far as TRAFFIC_KM or
 * TRAFFIC_S, or to where it was furthest. The taxiing before and after
 * belongs to them, as far as the log has it; where an airplane only touched
 * the runway, one ends and the next begins over the middle of the field.
 * `elevationFt` is the airfield's own, where it is known.
 */
export function fieldTraffic(
  flights: Iterable<readonly FilmFix[]>,
  at: Coordinate,
  elevationFt?: number,
): FieldTraffic {
  const traffic: FieldTraffic = {
    tracks: [],
    rounds: [],
    departures: 0,
    arrivals: 0,
  };
  for (const flight of flights) {
    const km = flight.map((fix) => kmFrom(fix, at));
    const end = flight.length - 1;
    // The ground as the build knows it, or else the lowest the flight was
    // over the field, unless it never was down there
    let lowest = flight.reduce(
      (least, { ft }, i) => (km[i]! < FIELD_KM ? Math.min(least, ft) : least),
      Infinity,
    );
    if (
      elevationFt !== undefined &&
      lowest - elevationFt > FIELD_LEEWAY_FT &&
      Math.min(km[0]!, km[end]!) > FIELD_KM
    ) {
      lowest = elevationFt;
    }
    const low = flight.map(
      ({ ft, groundFt }, i) =>
        km[i]! < FIELD_KM && ft - (groundFt ?? lowest) < FIELD_FT,
    );
    const slow = flight.map(({ knots }, i) => low[i]! && knots < TAXI_KNOTS);
    /** Null for a single fix, which goes nowhere: up over the field, say */
    const cut = (from: number, to: number): FilmFix[] | null => {
      if (from >= to) return null;
      const track = taxied(
        flight.slice(from, to + 1),
        slow.slice(from, to + 1),
      );
      traffic.tracks.push(track);
      return track;
    };
    const stays = staysOf(flight, low, slow, km);
    for (let k = 0; k <= stays.length; k++) {
      // Away between two times over the field, or before the first of them,
      // or after the last
      const [left, back] = [stays[k - 1], stays[k]];
      const from = left?.last ?? 0;
      const until = back?.first ?? end;
      if (from >= until || (!left && !back)) continue;
      const turn = furthest(km, from, until);
      const first = left?.first === 0 ? 0 : (left?.middle ?? 0);
      const last = back?.last === end ? end : (back?.middle ?? end);
      const spent = flight[until]!.s - flight[from]!.s;
      if (left && back && km[turn]! < ROUND_KM && spent < ROUND_S) {
        const round = cut(first, last);
        if (round) traffic.rounds.push(round);
        continue;
      }
      if (left) {
        let out = from;
        while (
          out < turn &&
          km[out]! < TRAFFIC_KM &&
          flight[out]!.s - flight[from]!.s < TRAFFIC_S
        ) {
          out++;
        }
        if (cut(first, out)) traffic.departures++;
      }
      if (back) {
        let into = until;
        while (
          into > turn &&
          km[into]! < TRAFFIC_KM &&
          flight[until]!.s - flight[into]!.s < TRAFFIC_S
        ) {
          into--;
        }
        if (cut(into, last)) traffic.arrivals++;
      }
    }
  }
  return traffic;
}

/** A time low over the field: its fixes, and the one it is cut at */
interface Stay {
  first: number;
  last: number;
  middle: number;
}

/**
 * The times `low` over the field; up for less than AWAY_S in between is
 * one time. Each is cut where the airplane stood, or where it was nearest
 * the middle of the field if it never slowed down.
 */
function staysOf(
  flight: readonly FilmFix[],
  low: readonly boolean[],
  slow: readonly boolean[],
  km: readonly number[],
): Stay[] {
  const spans: { first: number; last: number }[] = [];
  low.forEach((isLow, i) => {
    if (!isLow) return;
    const before = spans.at(-1);
    // Before the first of them, the log may begin with a bump
    const since = flight[before?.last ?? 0]!.s;
    if (before && flight[i]!.s - since < AWAY_S) before.last = i;
    else if (!before && flight[i]!.s < AWAY_S)
      spans.push({ first: 0, last: i });
    else if (before?.last === i - 1) before.last = i;
    else spans.push({ first: i, last: i });
  });
  const last = spans.at(-1);
  const end = flight.length - 1;
  if (last && flight[end]!.s - flight[last.last]!.s < AWAY_S) last.last = end;
  return spans.map((span) => {
    const inside = low.flatMap((isLow, i) =>
      isLow && i >= span.first && i <= span.last ? [i] : [],
    );
    const standing = inside.filter((i) => slow[i]);
    const middle =
      standing[standing.length >> 1] ??
      inside.reduce((best, i) => (km[i]! < km[best]! ? i : best));
    return { ...span, middle };
  });
}

/** The index of the most of `km` from one index to another */
function furthest(km: readonly number[], from: number, to: number): number {
  let best = from;
  for (let i = from; i <= to; i++) if (km[i]! > km[best]!) best = i;
  return best;
}

/** `track` on a clock from 0 that runs evenly while it taxies (`slow`) */
function taxied(
  track: readonly FilmFix[],
  slow: readonly boolean[],
): FilmFix[] {
  const kept: FilmFix[] = [];
  let before = track[0]!;
  let s = 0;
  track.forEach((fix, i) => {
    const last = kept.at(-1);
    if (last && slow[i]) {
      const step = kmFrom(fix, [last.lat, last.lng]);
      if (step < TAXI_STEP_KM && i < track.length - 1) {
        before = fix;
        return;
      }
      s += (step * 1000) / TAXI_MS;
    } else s += fix.s - before.s;
    kept.push({ ...fix, s });
    before = fix;
  });
  return kept;
}

/** The map ends here towards the poles, where its square does */
const MAP_LAT = 85.0511;

/**
 * How far down the map a latitude is, 0 at its top and 1 at its bottom. As
 * mercatorY of utils/mercator.ts, which is the feature bundle's (see
 * story.ts).
 */
export function mapRow(lat: number): number {
  const at = Math.max(-MAP_LAT, Math.min(MAP_LAT, lat)) * DEGREES_TO_RADIANS;
  return (1 - Math.asinh(Math.tan(at)) / Math.PI) / 2;
}

/**
 * The map laid flat around `home`, in kilometres as long as they are there:
 * x to the east and y to the north, so the ground is the square of the
 * tiles it is made of
 */
export interface FilmPlane {
  /** Kilometres the world is wide at the latitude of `home` */
  world: number;
  x: (lng: number) => number;
  y: (lat: number) => number;
}

export function filmPlane([lat, lng]: Coordinate): FilmPlane {
  const world =
    (EARTH_CIRCUMFERENCE_M / 1000) * Math.cos(lat * DEGREES_TO_RADIANS);
  const top = mapRow(lat);
  return {
    world,
    x: (to) => (turnOf(lng, to) / 360) * world,
    y: (to) => (top - mapRow(to)) * world,
  };
}

/**
 * Where on `plane` the fixes of `track` are, from the west to the east. The
 * plane ends opposite the home base, but a flight across that line goes on
 * beyond it rather than all the way around: only its fix nearest to home is
 * sure to be on the plane.
 */
export function eastings(
  track: readonly FilmFix[],
  { x, world }: FilmPlane,
): number[] {
  const on = track.map(({ lng }) => x(lng));
  const along: number[] = [];
  let nearest = 0;
  on.forEach((km, i) => {
    const before = along[i - 1] ?? km;
    along.push(km + world * Math.round((before - km) / world));
    if (Math.abs(km) < Math.abs(on[nearest]!)) nearest = i;
  });
  const off = (along[nearest] ?? 0) - (on[nearest] ?? 0);
  return along.map((km) => km - off);
}

/** The numbers of a point of a smoothed track: x, y, height, seconds, ground */
export const FILM_POINT = 5;

/**
 * `track` on `plane` as points `stepKm` apart, one after the other in one
 * array, FILM_POINT numbers each and all lengths in kilometres. The fixes
 * of a log lie unevenly and jump, which shows as beads and corners in a
 * line that glows, so the way, the height and the ground are smoothed by
 * as many points as `soft` says. While it taxies the points are `taxiKm`
 * apart, or the corners of the taxiways were smoothed away.
 */
export function smoothTrack(
  track: readonly FilmFix[],
  plane: FilmPlane,
  stepKm: number,
  soft: readonly [way: number, height: number, ground: number],
  taxiKm = stepKm,
): Float32Array {
  const east = eastings(track, plane);
  const fixes = track.map(({ lat, ft, groundFt = 0, s }, i) => [
    east[i]!,
    plane.y(lat),
    (ft * FEET_TO_METERS) / 1000,
    s,
    (Math.max(0, groundFt) * FEET_TO_METERS) / 1000,
  ]);
  // How many points it is to each fix
  const along = [0];
  for (let i = 1; i < fixes.length; i++) {
    const [a, b] = [fixes[i - 1]!, fixes[i]!];
    const step = track[i]!.knots < TAXI_KNOTS ? taxiKm : stepKm;
    along.push(along[i - 1]! + Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) / step);
  }
  const length = along.at(-1) ?? 0;
  const last = Math.max(2, Math.ceil(length));
  const columns = Array.from(
    { length: FILM_POINT },
    () => new Float64Array(last + 1),
  );
  for (let k = 0, i = 0; k <= last; k++) {
    const at = (length * k) / last;
    while (i < fixes.length - 2 && along[i + 1]! < at) i++;
    const span = along[i + 1]! - along[i]!;
    const part = span > 0 ? Math.min(1, (at - along[i]!) / span) : 0;
    columns.forEach((column, c) => {
      const from = fixes[i]![c]!;
      column[k] = from + (fixes[i + 1]![c]! - from) * part;
    });
  }
  const [way, height, ground] = soft;
  const smoothed = [way, way, height, 0, ground].map((sigma, c) =>
    sigma ? blurred(columns[c]!, sigma) : columns[c]!,
  );
  const points = new Float32Array((last + 1) * FILM_POINT);
  smoothed.forEach((column, c) => {
    for (let k = 0; k <= last; k++) points[k * FILM_POINT + c] = column[k]!;
  });
  return points;
}

/** `values` under a Gaussian, which narrows to nothing towards both ends */
function blurred(values: Float64Array, sigma: number): Float64Array {
  const reach = Math.ceil(sigma * 2.5);
  const weights = Array.from({ length: reach + 1 }, (_, q) =>
    Math.exp((-q * q) / (2 * sigma * sigma)),
  );
  const last = values.length - 1;
  return values.map((_, k) => {
    const wide = Math.min(reach, k, last - k);
    let sum = 0;
    let total = 0;
    for (let q = -wide; q <= wide; q++) {
      const weight = weights[Math.abs(q)]!;
      sum += weight * values[k + q]!;
      total += weight;
    }
    return sum / total;
  });
}

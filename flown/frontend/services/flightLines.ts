/**
 * The lines the year worker (services/yearWorker.ts) draws along the
 * flights: the heat lines and the colour layers' lines.
 *
 * Both run along the curve through the fixes (calculations/curves.ts).
 * Worked out on the page, the curves of all years of the sample flights
 * took the main thread about 60 ms, the heat lines 100 ms on top, and the
 * colour lines handed to MapLibre as objects another 50 to 75 ms for its
 * copy of them, each time (on a desktop; three to five times that on a
 * phone). So the page packs the segments of a dataset into columns
 * (flightColumns) and hands them to the worker with the first lines asked
 * of it. The worker keeps them for the lines asked next, smooths them, and
 * writes the lines as GeoJSON text, which the sources are given a URL of,
 * as the heat source is (see services/heatSource.ts). The page sends no
 * more than which flights a heat keeps, or the runs of a colour layer.
 *
 * Like everything else in yearWorker.bundle.js this is no part of what a
 * first visit downloads, and the page writes the same lines with it where
 * the worker cannot be used (services/yearDecoder.ts).
 */
import type { PathSegment } from "../types";
import type { Coordinate } from "../utils/geometry";
import { toLngLat, toLngLatAfter, type LngLatTuple } from "../utils/mapHelpers";
import { signOfLife } from "../utils/signOfLife";
import { FLAT_TURN_STEP_DEG } from "../calculations/curves";
import {
  heatLinesAlong,
  heatWeight,
  type SegmentList,
} from "../calculations/heatLines";
import { heatLineTone } from "../calculations/heatTone";
import { smoothFlights } from "../calculations/smoothing";
import {
  collection,
  degrees,
  flatLines,
  json,
  linesSource,
} from "./heatSource";

/**
 * The segments of a dataset as columns, as much of them as the lines read:
 * where each is, of which path, how fast and when
 */
export interface FlightColumns {
  pathIds: Float64Array;
  /** Latitude and longitude of the start of each segment, then of its end */
  coords: Float64Array;
  /** Knots, see PathSegment.groundspeed_knots */
  speeds: Float64Array;
  /** NaN for a segment without a time */
  times: Float64Array;
  /** Sparse pairs of final segment index and logged end time */
  ends: Float64Array;
}

/** The columns of `segments`, see FlightColumns */
export function flightColumns(segments: readonly PathSegment[]): FlightColumns {
  const count = segments.length;
  const ends: number[] = [];
  const columns = {
    pathIds: new Float64Array(count),
    coords: new Float64Array(count * 4),
    speeds: new Float64Array(count),
    times: new Float64Array(count),
  };
  const { pathIds, coords, speeds, times } = columns;
  segments.forEach((segment, index) => {
    const [start, end] = segment.coords;
    pathIds[index] = segment.path_id;
    coords[index * 4] = start[0];
    coords[index * 4 + 1] = start[1];
    coords[index * 4 + 2] = end[0];
    coords[index * 4 + 3] = end[1];
    speeds[index] = segment.groundspeed_knots;
    times[index] = segment.time ?? NaN;
    if (segment.end_time !== undefined) ends.push(index, segment.end_time);
  });
  return { ...columns, ends: Float64Array.from(ends) };
}

/** The buffers of `columns`, for the transfer list of postMessage */
export function columnBuffers(columns: FlightColumns): ArrayBuffer[] {
  return Object.values(columns).map(
    (column: Float64Array) => column.buffer as ArrayBuffer,
  );
}

/** Flights to draw lines along: their segments and the curves through them */
export interface Flights {
  segments: SegmentList;
  /** One after another, by the runs of segments of one path */
  curves: FlightCurve[];
  /**
   * Carry `line`, which ends where the segment at `index` starts, on to its
   * end along the curve, as appendCurve of calculations/curves.ts does
   */
  append: (line: LngLatTuple[], index: number) => void;
}

/** The curve of a flight, see SmoothedFlights, as columns */
interface FlightCurve {
  /** Latitude and longitude of each point */
  points: Float64Array;
  /** Per segment of the flight: where its start and its end are in `points` */
  from: Int32Array;
  to: Int32Array;
}

/** The curve of a flight, whose segments are `segments` */
function curveOf(segments: readonly PathSegment[]): FlightCurve {
  const { chains, chainOf, from, to } = smoothFlights(segments, () => 0, {
    turnStepDeg: FLAT_TURN_STEP_DEG,
  });
  // The chains of the flight, which a gap in its log parts, one after another
  const starts: number[] = [];
  let count = 0;
  for (const { points } of chains) {
    starts.push(count);
    count += points.length;
  }
  const points = new Float64Array(count * 2);
  let at = 0;
  for (const chain of chains) {
    for (const [lat, lng] of chain.points) {
      points[at++] = lat;
      points[at++] = lng;
    }
  }
  const inPoints = (index: number, i: number): number =>
    starts[chainOf[i]!]! + index;
  return { points, from: from.map(inPoints), to: to.map(inPoints) };
}

/**
 * The curves the worker smoothed, by path: every dataset it is handed
 * brings segments of its own, and the flights of a year are those of all
 * years as well, their segments in the same order. Those of the flights
 * handed over last and no more.
 */
let heldCurves = new Map<number, FlightCurve>();

/**
 * The flights of `columns`, which it keeps and reads: segments as the lines
 * read them, with no altitude, made as they are asked for, and their
 * curves. An object per segment and per point of a curve was the largest
 * thing the worker held for the whole visit, a multiple of the columns.
 */
export function flightsOf(columns: FlightColumns): Flights {
  const { pathIds, coords, speeds, times, ends } = columns;
  const length = coords.length / 4;
  const endTimes = new Map<number, number>();
  for (let i = 0; i < ends.length; i += 2) {
    endTimes.set(ends[i]!, ends[i + 1]!);
  }
  const segmentAt = (index: number): PathSegment => {
    // Whatever goes through the flights comes by here
    if (index % 1024 === 0) signOfLife();
    const at = index * 4;
    const segment: PathSegment = {
      path_id: pathIds[index]!,
      coords: [
        [coords[at]!, coords[at + 1]!],
        [coords[at + 2]!, coords[at + 3]!],
      ],
      altitude_ft: NaN,
      groundspeed_knots: speeds[index]!,
    };
    const time = times[index]!;
    if (!Number.isNaN(time)) segment.time = time;
    const endTime = endTimes.get(index);
    if (endTime !== undefined) segment.end_time = endTime;
    return segment;
  };

  const before = heldCurves;
  heldCurves = new Map();
  const curves: FlightCurve[] = [];
  /** Per segment: its curve, and the first segment on that */
  const curveAt = new Int32Array(length);
  const firsts: number[] = [];
  for (let first = 0, end = 0; first < length; first = end) {
    const pathId = pathIds[first]!;
    do end++;
    while (pathIds[end] === pathId);
    // Only the first of two runs of a path is held, so neither takes the
    // curve of the other
    const again = heldCurves.has(pathId);
    let curve = again ? undefined : before.get(pathId);
    if (curve?.to.length !== end - first) {
      const segments: PathSegment[] = [];
      for (let index = first; index < end; index++) {
        segments.push(segmentAt(index));
      }
      curve = curveOf(segments);
    }
    if (!again) heldCurves.set(pathId, curve);
    curveAt.fill(curves.length, first, end);
    curves.push(curve);
    firsts.push(first);
  }

  return {
    segments: {
      length,
      at: (index) => (index < length ? segmentAt(index) : undefined),
    },
    curves,
    append: (line, index) => {
      const curve = curveAt[index]!;
      const { points, from, to } = curves[curve]!;
      const own = index - firsts[curve]!;
      for (let i = from[own]! + 1; i <= to[own]!; i++) {
        const point: Coordinate = [points[2 * i]!, points[2 * i + 1]!];
        line.push(toLngLatAfter(point, line[line.length - 1]));
      }
    },
  };
}

/** What the heat lines of a heat are asked for with */
export interface HeatLinesAsk {
  /** The paths the heat keeps, null for all of them */
  keep: Float64Array | null;
  /** What the heat is scaled by, see heatExposure */
  exposure: number;
}

/**
 * The content of the heat line source: the lines of heatLinesAlong of the
 * flights `ask` keeps, as bright as the heatmap draws the same heat
 */
export function heatLinesSource(
  { segments, append }: Flights,
  { keep, exposure }: HeatLinesAsk,
): Blob {
  const kept = keep && new Set(keep);
  return linesSource(
    flatLines(
      heatLinesAlong(
        append,
        segments,
        (pathId) => !kept || kept.has(pathId),
        (segment, next) => heatWeight(segment, next) * exposure,
        heatLineTone,
      ),
    ),
  );
}

/** The runs of a colour layer (see ui/pathRuns.ts), as columns */
export interface FlatRuns {
  /** Half-open range of the segments of each run */
  starts: Uint32Array;
  ends: Uint32Array;
  pathIds: Float64Array;
  colors: string[];
  /** The generation of the runs, see RunTable.g in ui/pathRuns.ts */
  g: number;
}

/** What a run is of a colour layer, as much as its line needs */
export interface LineRun {
  start: number;
  end: number;
  pathId: number;
  color: string;
}

/** `runs` as columns, see FlatRuns */
export function flatRuns(runs: readonly LineRun[], g: number): FlatRuns {
  return {
    starts: Uint32Array.from(runs, (run) => run.start),
    ends: Uint32Array.from(runs, (run) => run.end),
    pathIds: Float64Array.from(runs, (run) => run.pathId),
    colors: runs.map((run) => run.color),
    g,
  };
}

/**
 * The content of a colour layer's source: a LineString per run along the
 * curve through its fixes, each point in the copy of the world of the one
 * before, with the run's index as `r`, its generation as `g`, its path and
 * its colour (see PathRunProperties), at 7 decimals like the heat lines
 */
export function runsSource(
  { segments, append }: Flights,
  runs: FlatRuns,
): Blob {
  const { starts, ends, pathIds, colors, g } = runs;
  return collection(starts.length, (r) => {
    const start = starts[r]!;
    const line: LngLatTuple[] = [toLngLat(segments.at(start)!.coords[0])];
    for (let i = start; i < ends[r]!; i++) append(line, i);
    return (
      '{"type":"Feature","properties":{"r":' +
      r +
      ',"g":' +
      g +
      ',"pathId":' +
      json(pathIds[r]!) +
      ',"color":' +
      JSON.stringify(colors[r]) +
      '},"geometry":{"type":"LineString","coordinates":[' +
      line
        .map(
          ([lng, lat]) =>
            "[" + degrees(lng, 1e7) + "," + degrees(lat, 1e7) + "]",
        )
        .join() +
      "]}}"
    );
  });
}

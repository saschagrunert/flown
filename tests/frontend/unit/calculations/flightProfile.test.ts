/**
 * The profile of one flight and the figures of its stats row
 * (calculations/flightProfile.ts): the lowest height above the ground en
 * route and the time spent low, both leaving out FIELD_RADIUS_KM around
 * every field.
 */
import { describe, it, expect } from "vitest";
import {
  cameDownUnmarked,
  FIELD_RADIUS_KM,
  flightOrder,
  flightProfile,
  joinProfiles,
  LEG_GAP_SHARE,
  locate,
  locateOnLegs,
  valueAt,
  type FlightProfile,
} from "../../../../flown/frontend/calculations/flightProfile";
import { heightsAboveGround } from "../../../../flown/frontend/calculations/statistics";
import type { PathInfo, PathSegment } from "../../../../flown/frontend/types";

/** A 25th of a degree of latitude, in km: 4.45 */
const STEP_KM = 4.448;

/**
 * A flight due north from a field at 50.00 N to one at 50.40 N, one fix a
 * 25th of a degree (4.45 km) after the other, a minute apart, over
 * ground at 300 ft. Segment i ends at fix i + 1, which its altitude and
 * ground are of.
 */
const ALTITUDES = [800, 1500, 2500, 1100, 1200, 3000, 3000, 1800, 600, 300];

function flight(
  options: {
    altitudes?: number[];
    ground?: number[] | null;
    timed?: boolean;
  } = {},
): PathSegment[] {
  const altitudes = options.altitudes ?? ALTITUDES;
  return altitudes.map((altitude, i) => ({
    path_id: 7,
    coords: [
      [50 + i / 25, 8],
      [50 + (i + 1) / 25, 8],
    ],
    altitude_ft: altitude,
    groundspeed_knots: 90,
    ...(options.timed === false ? {} : { time: i * 60 }),
    ...(options.ground === null
      ? {}
      : { ground_ft: options.ground?.[i] ?? 300 }),
  }));
}

describe("flightProfile", () => {
  it("leaves out the first and last 8 km around each end of the flight", () => {
    // Fix 1 is 4.4 km from the departure field and fixes 9 and 10 within
    // 8 km of the arrival: the 500 ft of the climb-out and the 300 ft of
    // the approach are not en route
    const profile = flightProfile(flight(), [])!;

    expect(profile.timed).toBe(true);
    expect(profile.fromTerrain).toBe(true);
    // The dip to 1,100 ft over ground at 300
    expect(profile.lowestEnRouteFt).toBe(800);
    // Segments 3 and 4 are below 1,000 ft above the ground, a minute each
    expect(profile.lowSeconds).toBe(120);
    expect(profile.maxAltitudeFt).toBe(3000);
    // Where each segment starts, at the end of the one before it: a
    // segment's altitude is the one at its end
    expect(Array.from(profile.altitudeFt)).toEqual([
      ALTITUDES[0],
      ...ALTITUDES.slice(0, -1),
    ]);
    expect(profile.legs[0]!.endAltitudeFt).toBe(ALTITUDES.at(-1));
    expect(Array.from(profile.groundFt)).toEqual(ALTITUDES.map(() => 300));
    expect(Array.from(profile.x)).toEqual(ALTITUDES.map((_, i) => i * 60));
  });

  it("leaves out the fields it is given as well", () => {
    // A field under fix 4: fixes 3 to 5 are within 8 km of it, the dip
    // with them
    const profile = flightProfile(flight(), [[50.16, 8]])!;

    expect(profile.lowestEnRouteFt).toBe(1200);
    expect(profile.lowSeconds).toBe(0);
  });

  it("leaves out an unmarked field the flight came down at (regression)", () => {
    // Down to 20 ft over fix 4, at a field the site has no marker for: it
    // read as the lowest en route
    const altitudes = [...ALTITUDES];
    altitudes[3] = 320;

    expect(flightProfile(flight({ altitudes }), [])!.lowestEnRouteFt).toBe(20);
    const profile = flightProfile(flight({ altitudes }), [], undefined, true)!;
    expect(profile.lowestEnRouteFt).toBe(1200);
    expect(profile.lowSeconds).toBe(0);
    // Low, but not down at a field: it stays
    expect(flightProfile(flight(), [], undefined, true)!.lowestEnRouteFt).toBe(
      800,
    );
  });

  it.each([
    [90, 1200],
    [110, 110],
  ])(
    "takes a low point %i ft up for an unmarked field below 100 ft only",
    (height, lowest) => {
      const altitudes = [...ALTITUDES];
      altitudes[3] = 300 + height;

      const profile = flightProfile(
        flight({ altitudes }),
        [],
        undefined,
        true,
      )!;
      expect(profile.lowestEnRouteFt).toBe(lowest);
    },
  );

  it("measures a field far off in latitude not at all", () => {
    const profile = flightProfile(flight(), [[51, 8]])!;

    expect(profile.lowestEnRouteFt).toBe(800);
  });

  it("measures the radius along the ground", () => {
    expect(FIELD_RADIUS_KM).toBeLessThan(2 * STEP_KM);
    expect(FIELD_RADIUS_KM).toBeGreaterThan(STEP_KM);
  });

  it("takes the exact highest altitude where the export has it", () => {
    expect(flightProfile(flight(), [], 3040)!.maxAltitudeFt).toBe(3040);
  });

  it("stands a flight without terrain on its field", () => {
    // The field level is the lowest of the flight's altitudes (the first
    // percentile of ten), 300 ft: the same heights as over the terrain
    const profile = flightProfile(flight({ ground: null }), [])!;

    expect(profile.fromTerrain).toBe(false);
    expect(profile.lowestEnRouteFt).toBe(800);
    expect(Array.from(profile.groundFt)).toEqual(ALTITUDES.map(() => 300));
  });

  it("measures a height below the ground as none", () => {
    // The elevation model is off by more than the flight is above it
    const ground = ALTITUDES.map(() => 300);
    ground[3] = 1150;
    const profile = flightProfile(flight({ ground }), [])!;

    expect(profile.lowestEnRouteFt).toBe(0);
  });

  it("runs along the distance for a flight without times", () => {
    const profile = flightProfile(flight({ timed: false }), [])!;

    expect(profile.timed).toBe(false);
    expect(profile.lowSeconds).toBeNull();
    expect(profile.lowestEnRouteFt).toBe(800);
    expect(profile.x[0]).toBe(0);
    expect(profile.x[1]).toBeCloseTo(STEP_KM, 2);
    expect(profile.x[9]).toBeCloseTo(9 * STEP_KM, 1);
    expect(profile.legs[0]!.end).toBeCloseTo(10 * STEP_KM, 1);
  });

  it("ends where the last segment does, not where it starts (regression)", () => {
    const segments = flight();
    segments[9]!.end_time = 1080;

    expect(flightProfile(segments, [])!.legs).toEqual([
      {
        first: 0,
        last: 9,
        end: 1080,
        endAltitudeFt: 300,
        endGroundFt: 300,
        timed: true,
      },
    ]);
    // Older exports have no end
    expect(flightProfile(flight(), [])!.legs[0]!.end).toBe(540);
  });

  it("takes a flight whose times never move on as one without", () => {
    const segments = flight().map((segment) => ({ ...segment, time: 0 }));

    expect(flightProfile(segments, [])!.timed).toBe(false);
  });

  it("has no en-route figure for a flight that never left the field", () => {
    const profile = flightProfile(flight({ altitudes: [300, 400] }), [])!;

    expect(profile.lowestEnRouteFt).toBeNull();
    expect(profile.lowSeconds).toBe(0);
  });

  it("has no profile for fewer than two segments", () => {
    expect(flightProfile(flight({ altitudes: [300] }), [])).toBeNull();
    expect(flightProfile([], [])).toBeNull();
  });
});

describe("cameDownUnmarked", () => {
  const codes = new Set(["EDAA", undefined]);

  it("finds a touchdown at a field the site has no airport for", () => {
    const at = (code: string) => ({
      id: 1,
      go_arounds: 0,
      touchdowns: [
        ["EDAA", "09"],
        [code, null],
      ] as NonNullable<PathInfo["touchdowns"]>,
    });

    expect(cameDownUnmarked(at("EDAA"), codes)).toBe(false);
    expect(cameDownUnmarked(at("EDBB"), codes)).toBe(true);
    expect(cameDownUnmarked({ id: 1 }, codes)).toBe(false);
  });

  it("takes a go-around for one, which comes without its field", () => {
    expect(cameDownUnmarked({ id: 1, go_arounds: 1 }, codes)).toBe(true);
  });
});

describe("heightsAboveGround", () => {
  it("measures over the terrain where every segment has it", () => {
    const heights = heightsAboveGround(flight());

    expect(heights.heightFt(flight()[2]!, 2500)).toBe(2200);
    expect(heights.fromTerrain).toBe(true);
  });

  it("measures over the field where a segment has no terrain", () => {
    const segments = flight({ ground: null });
    const heights = heightsAboveGround(segments);

    expect(heights.heightFt(segments[2]!, 2500)).toBe(2200);
    expect(heights.fromTerrain).toBe(false);
  });
});

describe("locate and valueAt", () => {
  /** Four segments, the last of which ends at 50 */
  const xs = [0, 10, 20, 40, 50];
  const x = (i: number): number => xs[i]!;

  it("finds the segment a value falls in, and how far on", () => {
    expect(locate(4, x, 15)).toEqual({ index: 1, fraction: 0.5 });
    expect(locate(4, x, 30)).toEqual({ index: 2, fraction: 0.5 });
    expect(locate(4, x, 10)).toEqual({ index: 1, fraction: 0 });
  });

  it("stops at either end", () => {
    expect(locate(4, x, -5)).toEqual({ index: 0, fraction: 0 });
    expect(locate(4, x, 40)).toEqual({ index: 3, fraction: 0 });
    expect(locate(4, x, 45)).toEqual({ index: 3, fraction: 0.5 });
    expect(locate(4, x, 400)).toEqual({ index: 3, fraction: 1 });
    // A last segment that ends where it starts
    expect(locate(1, () => 5, 5)).toEqual({ index: 0, fraction: 0 });
  });

  it("gives the value between two starts back", () => {
    expect(valueAt(x, { index: 1, fraction: 0.5 })).toBe(15);
    expect(valueAt(x, locate(4, x, 33))).toBe(33);
    // The last segment goes towards its end
    expect(valueAt(x, { index: 3, fraction: 0.5 })).toBe(45);
  });
});

describe("flightOrder", () => {
  it("orders the flights by year, then as the files were read", () => {
    const pathInfo = [
      { id: 5, year: 2025 },
      { id: 2, year: 2024 },
      { id: 9, year: 2025 },
      { id: 4, year: 2024 },
      { id: 1, year: 2023 },
    ];

    expect(flightOrder(pathInfo, new Set([9, 4, 5]))).toEqual([4, 5, 9]);
    expect(flightOrder(pathInfo, new Set([9, 5, 1]))).toEqual([1, 5, 9]);
    expect(flightOrder(pathInfo, new Set([3]))).toEqual([]);
  });
});

describe("joinProfiles", () => {
  /** Nine minutes north, then two of a short hop that climbs to 4,000 ft */
  const first = (): FlightProfile => flightProfile(flight(), [])!;
  const second = (): FlightProfile =>
    flightProfile(flight({ altitudes: [500, 4000, 600] }), [])!;
  /** 3 % of the 540 s and 120 s of the two */
  const GAP_S = (540 + 120) * LEG_GAP_SHARE;

  it("puts the flights one after another with a narrow gap between them", () => {
    const joined = joinProfiles([first(), second()]);

    expect(joined.timed).toBe(true);
    expect(joined.legs).toEqual([
      expect.objectContaining({ first: 0, last: 9, end: 540, timed: true }),
      expect.objectContaining({
        first: 10,
        last: 12,
        end: joined.x[12],
        endAltitudeFt: second().legs[0]!.endAltitudeFt,
        endGroundFt: 300,
        timed: true,
      }),
    ]);
    expect(joined.segments).toHaveLength(13);
    expect([...joined.x.slice(0, 10)]).toEqual([
      0, 60, 120, 180, 240, 300, 360, 420, 480, 540,
    ]);
    // Each flight from 0, after the gap: never the time on the ground
    expect(joined.x[10]).toBeCloseTo(540 + GAP_S, 9);
    expect(joined.x[12]).toBeCloseTo(540 + GAP_S + 120, 9);
    expect(joined.altitudeFt[12]).toBe(4000);
    expect(joined.groundFt[11]).toBe(300);
  });

  it("puts a flight after the end of the one before (regression)", () => {
    const segments = flight();
    segments[9]!.end_time = 600;
    const joined = joinProfiles([flightProfile(segments, [])!, second()]);

    expect(joined.legs[0]!.end).toBe(600);
    expect(joined.x[10]).toBeCloseTo(600 + 720 * LEG_GAP_SHARE, 9);
    // Within the last segment, and at the nearer end in the gap
    expect(locateOnLegs(joined, 570)).toEqual({ index: 9, fraction: 0.5 });
    expect(locateOnLegs(joined, 601)).toEqual({ index: 9, fraction: 1 });
  });

  it("gives the figures of all the flights", () => {
    const a = first();
    const joined = joinProfiles([a, second()]);

    expect(joined.maxAltitudeFt).toBe(4000);
    // The hop never gets 8 km from both its ends: the first's lowest
    expect(joined.lowestEnRouteFt).toBe(a.lowestEnRouteFt);
    expect(joined.lowSeconds).toBe(a.lowSeconds);
    expect(joined.fromTerrain).toBe(true);
  });

  it("runs along the distance once a flight has no times", () => {
    const joined = joinProfiles([
      first(),
      flightProfile(flight({ timed: false }), [])!,
    ]);

    expect(joined.timed).toBe(false);
    expect(joined.lowSeconds).toBeNull();
    // The timed one by its km as well
    expect(joined.x[1]).toBeCloseTo(STEP_KM, 2);
    const gap = 20 * STEP_KM * LEG_GAP_SHARE;
    expect(joined.x[10]).toBeCloseTo(10 * STEP_KM + gap, 1);
  });

  it("joins flights of more segments than a call takes arguments (regression)", () => {
    // Some four times what fails on a page: the worker of the tests has as
    // much more of a stack
    const long = flightProfile(
      flight({ altitudes: new Array<number>(800_000).fill(1000) }),
      [],
    )!;
    const joined = joinProfiles([first(), long]);
    expect(joined.segments).toHaveLength(800_010);
    expect(joined.legs[1]).toMatchObject({ first: 10, last: 800_009 });
  });

  it("finds the nearer flight in a gap", () => {
    const joined = joinProfiles([first(), second()]);
    const at = (value: number) => locateOnLegs(joined, value);

    expect(at(300)).toEqual({ index: 5, fraction: 0 });
    expect(at(545)).toEqual({ index: 9, fraction: 0 });
    expect(at(540 + GAP_S - 1)).toEqual({ index: 10, fraction: 0 });
    expect(at(-10)).toEqual({ index: 0, fraction: 0 });
    expect(at(5000)).toEqual({ index: 12, fraction: 0 });
  });
});

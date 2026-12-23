import { describe, expect, it } from "vitest";
import { flightClock } from "../../../flown/frontend/calculations/flightClock";
import { computeFlightTotals } from "../../../flown/frontend/calculations/flightTotals";
import { segmentSeconds } from "../../../flown/frontend/calculations/heatLines";
import { perPathSeconds } from "../../../flown/frontend/calculations/panelStats";
import { replayCurve } from "../../../flown/frontend/features/replay";
import {
  flightColumns,
  flightsOf,
} from "../../../flown/frontend/services/flightLines";
import { expandYearData } from "../../../flown/frontend/services/yearDecode";
import { path, rawYear } from "../yearFixtures";

describe("time at the last moving fix", () => {
  it("counts the last segment once across statistics, replay and the heat worker", () => {
    const { path_segments: segments } = expandYearData(
      rawYear(
        2026,
        {
          1: path(
            [50, 8],
            [
              [50.01, 8, 500, 60, 10],
              [50.02, 8, 500, 60, 70],
            ],
          ),
          2: path([51, 8], [[51.01, 8, 500, 90, 20]]),
        },
        [{ id: 3 }, { id: 1, end_time: 130 }, { id: 2, end_time: 52.3 }],
      ),
    );
    expect(segments.map((s) => s.end_time)).toEqual([undefined, 130, 52.3]);
    const totals = computeFlightTotals(segments);
    const panel = perPathSeconds(segments);
    const clock = flightClock(segments);
    for (const [id, seconds] of [
      [1, 120],
      [2, 32.3],
    ] as const) {
      expect(totals.get(id)?.seconds).toBeCloseTo(seconds);
      expect(panel.get(id)).toBeCloseTo(seconds);
      expect(clock.duration.get(id)).toBeCloseTo(seconds);
    }
    const replay = replayCurve(segments, () => 0, undefined, undefined, 5);
    expect(replay.legs.map((leg) => leg.finish)).toEqual([120, 157.3]);
    const carried = flightsOf(flightColumns(segments)).segments;
    expect(segmentSeconds(carried.at(1)!, carried.at(2))).toBe(60);
    expect(segmentSeconds(carried.at(2)!, undefined)).toBeCloseTo(32.3);
  });

  it("does not apply an invalid or unreachable end to the last surviving row", () => {
    const { path_segments: segments } = expandYearData(
      rawYear(
        2026,
        {
          1: path(
            [50, 8],
            [
              [50.01, 8, 500, 60, 10],
              [NaN, 8, 500, 60, 70],
            ],
          ),
          2: path([51, 8], [[51.01, 8, 500, 90, 20]]),
          3: path([52, 8], [[52.01, 8, 500, 90]]),
        },
        [
          { id: 1, end_time: 130 },
          { id: 2, end_time: 10 },
          { id: 3, end_time: 90 },
        ],
      ),
    );
    expect(segments).toHaveLength(3);
    expect(segments.every((segment) => segment.end_time === undefined)).toBe(
      true,
    );
  });
});

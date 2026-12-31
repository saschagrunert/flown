import { describe, expect, it } from "vitest";
import {
  ribbonOf,
  screenCut,
} from "../../../../flown/frontend/calculations/ribbons";
import type { SmoothedFlights } from "../../../../flown/frontend/calculations/smoothing";
import type { Coordinate } from "../../../../flown/frontend/utils/geometry";

/** A flight straight north from `lat`, climbing `feet` over `count` points */
function climb(count: number, feet: number, lat = 48): SmoothedFlights {
  const points: Coordinate[] = [];
  const heights: number[] = [];
  for (let i = 0; i < count; i++) {
    points.push([lat + i * 0.0005, 8]);
    heights.push((feet * i) / (count - 1));
  }
  return {
    chains: [{ points, heights, vertex: points.map((_, i) => i) }],
    chainOf: new Int32Array(count - 1),
    from: Int32Array.from({ length: count - 1 }, (_, i) => i),
    to: Int32Array.from({ length: count - 1 }, (_, i) => i + 1),
  };
}

describe("ribbonOf", () => {
  it("cuts a steady climb into a piece per step of its zoom", () => {
    const feet = 4000;
    const flight = climb(401, feet);
    const { stepFt } = screenCut(8, 48);
    expect(stepFt).toBeGreaterThan(20);

    const pieces = ribbonOf(flight, 0, 400, 8, true);

    // A piece holds the heights of a step, which takes two quads of up to
    // a step each
    expect(pieces.length).toBeGreaterThanOrEqual(feet / stepFt / 2);
    expect(pieces.length).toBeLessThanOrEqual(Math.ceil(feet / stepFt) + 1);
    const heights = pieces.map(({ h }) => h);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(ribbonOf(flight, 0, 400, 8).length).toBe(400);
  });
});

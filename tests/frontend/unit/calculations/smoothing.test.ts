import { describe, expect, it } from "vitest";
import { smoothLine } from "../../../../flown/frontend/calculations/smoothing";

describe("smoothLine", () => {
  it("bends a turn between unevenly spaced fixes along a centripetal curve", () => {
    // 4 km, 1 km round a right angle, then 9 km. A uniform curve overshoots
    // the first corner to 0.0425 and backwards to -0.0006
    const line = smoothLine(
      [
        [0, 0],
        [0, 0.04],
        [0.01, 0.04],
        [0.1, 0.04],
      ],
      [500, 500, 500, 500],
      { turnStepDeg: 45 },
    );

    expect(line.vertex).toEqual([0, 2, 4, 5]);
    const [lat, lng] = line.points[3]!;
    expect(lat).toBeCloseTo(0.0039583, 6);
    expect(lng).toBeCloseTo(0.0408333, 6);
    expect(line.heights).toEqual([500, 500, 500, 500, 500, 500]);
  });
});

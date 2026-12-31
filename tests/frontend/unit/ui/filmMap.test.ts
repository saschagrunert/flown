import { afterEach, describe, expect, it, vi } from "vitest";
import { paintMap } from "../../../../flown/frontend/ui/filmMap";
import { recordCanvas } from "../../canvasRecorder";
import { writeTile, type FixtureShape } from "../../tileFixture";

const SQUARE = { left: 0, top: 0, side: 1000 };

/** A runway to the east-southeast, in the pieces a map has it in */
const RUNWAY = (ref?: string): FixtureShape[] =>
  [
    [500, 1000, 2500, 1600],
    [2500, 1600, 3500, 1900],
  ].map(([x0, y0, x1, y1]) => ({
    type: 2,
    lines: [
      [
        [x0!, y0!],
        [x1!, y1!],
      ],
    ],
    tags: { class: "runway", ...(ref ? { ref } : {}) },
  }));

function draw(
  tiles: Uint8Array[],
  metres = 1.5,
): ReturnType<typeof recordCanvas> {
  const recorder = recordCanvas();
  const ctx = document.createElement("canvas").getContext("2d")!;
  paintMap(
    ctx,
    tiles.map((bytes, index) => ({
      bytes,
      square: { ...SQUARE, left: index * SQUARE.side },
    })),
    metres,
  );
  return recorder;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the map over the ground of a film", () => {
  it("keeps each tile to its own square", () => {
    const tile = writeTile({
      water: [
        {
          type: 3,
          lines: [
            [
              [-80, 0],
              [4200, 0],
              [4200, 4096],
            ],
          ],
        },
      ],
    });
    const recorder = draw([tile, tile]);
    expect(recorder.calls("rect")).toEqual([
      [0, 0, 1000, 1000],
      [1000, 0, 1000, 1000],
    ]);
    expect(recorder.calls("clip")).toHaveLength(2);
    expect(recorder.calls("fill")).toHaveLength(2);
  });

  it("leaves out what a film has no use for, and a tile it cannot read", () => {
    const tile = writeTile({
      transportation: [
        {
          type: 2,
          lines: [
            [
              [0, 0],
              [9, 9],
            ],
          ],
          tags: { class: "ferry" },
        },
      ],
      place: [{ type: 1, lines: [[[1, 1]]] }],
    });
    const recorder = draw([tile, new Uint8Array([255, 255])]);
    expect(recorder.calls("stroke")).toEqual([]);
    expect(recorder.calls("fill")).toEqual([]);
  });

  it("draws a road as wide as it is, and no thinner than can be seen", () => {
    const road = writeTile({
      transportation: [
        {
          type: 2,
          lines: [
            [
              [0, 0],
              [4096, 0],
            ],
          ],
          tags: { class: "primary" },
        },
      ],
    });
    expect(draw([road], 1).calls("lineWidth=")).toEqual([[9]]);
    vi.restoreAllMocks();
    expect(draw([road], 12).calls("lineWidth=")).toEqual([[1.7]]);
  });

  it("puts each designator at the end one lands there from", () => {
    for (const ref of ["11/29", "29/11"]) {
      const recorder = draw([writeTile({ aeroway: RUNWAY(ref) })]);
      expect(recorder.texts()).toEqual(["11", "29"]);
      // From the west end first, whose heading is 107 degrees
      const [west, east] = recorder.calls("translate") as number[][];
      expect(west![0]).toBeCloseTo(500 / 4.096, 0);
      expect(east![0]).toBeCloseTo(3500 / 4.096, 0);
      const [turn] = recorder.calls("rotate")[0] as [number];
      expect((turn * 180) / Math.PI).toBeCloseTo(106.7, 0);
      vi.restoreAllMocks();
    }
  });

  it("marks each of two runways with the same designators", () => {
    const beside = RUNWAY("11/29").map((shape) => ({
      ...shape,
      lines: shape.lines.map((line) =>
        line.map(([x, y]): [number, number] => [x + 200, y + 700]),
      ),
    }));
    const tile = writeTile({ aeroway: [...RUNWAY("11/29"), ...beside] });
    const recorder = draw([tile]);
    expect(recorder.texts()).toEqual(["11", "29", "11", "29"]);
    const turns = recorder.calls("rotate").map(([turn]) => Number(turn));
    expect(turns.slice(3)).toEqual(turns.slice(0, 3));
  });

  it("marks no runway from afar, nor one it has no designators of", () => {
    expect(draw([writeTile({ aeroway: RUNWAY("11/29") })], 12).texts()).toEqual(
      [],
    );
    vi.restoreAllMocks();
    expect(draw([writeTile({ aeroway: RUNWAY() })]).texts()).toEqual([]);
    vi.restoreAllMocks();
    expect(draw([writeTile({ aeroway: RUNWAY("Grass") })]).texts()).toEqual([]);
  });

  it("does not mark a strip its bars would not fit on", () => {
    const tile = writeTile({ aeroway: RUNWAY("11/29") });
    expect(draw([tile], 0.2).texts()).toEqual([]);
  });
});

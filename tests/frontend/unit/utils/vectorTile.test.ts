import { describe, expect, it } from "vitest";
import { vectorTile } from "../../../../flown/frontend/utils/vectorTile";
import { writeTile } from "../../tileFixture";

describe("a vector tile", () => {
  const tile = writeTile(
    {
      aeroway: [
        {
          type: 2,
          lines: [
            [
              [0, 1000],
              [2000, 500],
              [-100, 500],
            ],
          ],
          tags: { class: "runway", ref: "11/29" },
        },
        { type: 1, lines: [[[5, 5]]], tags: { class: "gate" } },
      ],
      water: [
        {
          type: 3,
          lines: [
            [
              [0, 0],
              [1000, 0],
              [1000, 1000],
            ],
            [
              [100, 50],
              [200, 90],
              [200, 60],
            ],
          ],
          tags: { depth: 2.5, level: -3, salt: false, name: "Süßer See" },
        },
      ],
      place: [{ type: 1, lines: [[[1, 1]]] }],
    },
    1000,
  );

  it("has the lines and areas of the layers asked for", () => {
    const layers = vectorTile(tile, new Set(["aeroway", "water"]));
    expect([...layers.keys()]).toEqual(["aeroway", "water"]);
    expect(layers.get("aeroway")).toEqual([
      {
        area: false,
        lines: [
          [
            [0, 1],
            [2, 0.5],
            [-0.1, 0.5],
          ],
        ],
        tags: { class: "runway", ref: "11/29" },
      },
    ]);
    const [lake] = layers.get("water")!;
    expect(lake!.area).toBe(true);
    // The way of the hole goes on from where the way around it ended
    expect(lake!.lines.map((line) => line[0])).toEqual([
      [0, 0],
      [0.1, 0.05],
    ]);
  });

  it("knows what is said of a shape, whatever it is", () => {
    const [lake] = vectorTile(tile, new Set(["water"])).get("water")!;
    expect(lake!.tags).toEqual({
      depth: 2.5,
      level: -3,
      salt: false,
      name: "Süßer See",
    });
  });

  it("is refused where it is something else, or cut off", () => {
    const all = new Set(["aeroway", "water"]);
    const page = new TextEncoder().encode("<!doctype html><p>Not found");
    expect(() => vectorTile(page, all)).toThrow();
    expect(() => vectorTile(tile.slice(0, 1), all)).toThrow(/too early/);
    expect(vectorTile(new Uint8Array(), all).size).toBe(0);
  });
});

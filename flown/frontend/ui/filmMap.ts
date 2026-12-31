/**
 * The map over the satellite ground of a film: runways, taxiways,
 * buildings, roads and water as lines and areas, which stay sharp however
 * near the camera is. An airfield is a few pixels of the imagery.
 *
 * It is drawn from vector tiles of OpenStreetMap in the OpenMapTiles
 * schema, in the blues of the film and not in a map's colours, and without
 * a name on it but those of the runways.
 */
import type { TileShape } from "../utils/vectorTile";
import { vectorTile } from "../utils/vectorTile";

/** How one kind of thing is drawn; in the order they lie over each other */
interface Look {
  layer: string;
  /** Its classes; all of the layer without */
  classes?: readonly string[];
  fill?: string;
  stroke?: string;
  /** Metres a line of it is wide, and the pixels it is at least */
  metres?: number;
  least?: number;
}

const ROAD = "transportation";
const LOOKS: readonly Look[] = [
  {
    layer: "landuse",
    classes: ["residential", "commercial", "industrial", "retail"],
    fill: "rgba(104,158,232,.13)",
  },
  { layer: "landcover", classes: ["wood"], fill: "rgba(30,104,120,.2)" },
  {
    layer: "water",
    fill: "rgba(10,44,104,.9)",
    stroke: "rgba(92,156,236,.65)",
  },
  {
    layer: "waterway",
    classes: ["river", "canal"],
    stroke: "rgba(62,120,206,.85)",
    metres: 10,
    least: 1.6,
  },
  {
    layer: ROAD,
    classes: ["minor", "service", "track"],
    stroke: "rgba(128,176,240,.38)",
    metres: 5,
    least: 0.9,
  },
  {
    layer: ROAD,
    classes: ["rail"],
    stroke: "rgba(128,176,240,.45)",
    metres: 4,
    least: 1.1,
  },
  {
    layer: ROAD,
    classes: ["motorway", "trunk", "primary", "secondary", "tertiary"],
    stroke: "rgba(150,196,252,.6)",
    metres: 9,
    least: 1.7,
  },
  {
    layer: "building",
    fill: "rgba(126,178,246,.42)",
    stroke: "rgba(186,216,255,.75)",
  },
  {
    layer: "aeroway",
    classes: ["apron"],
    fill: "rgba(84,122,178,.5)",
    stroke: "rgba(170,204,250,.5)",
  },
  {
    layer: "aeroway",
    classes: ["taxiway"],
    fill: "rgba(96,136,196,.6)",
    stroke: "rgba(112,152,212,.7)",
    metres: 11,
    least: 1.6,
  },
  {
    layer: "aeroway",
    classes: ["runway"],
    fill: "rgba(206,226,255,.8)",
    stroke: "rgba(206,226,255,.85)",
    metres: 30,
    least: 3,
  },
];
const LAYERS: ReadonlySet<string> = new Set(LOOKS.map(({ layer }) => layer));

/**
 * With pixels smaller than this (m) a runway is dark between two edges and
 * has its markings
 */
const MARKED_M = 4;
const EDGE_M = 1.6;
const ASPHALT = "rgb(20,34,60)";
const PAINT = "rgba(232,242,255,.95)";

type Spot = readonly [x: number, y: number];

/** The square of the canvas a tile is drawn in */
export interface Square {
  left: number;
  top: number;
  side: number;
}

/**
 * Draw `tiles` on `ctx`, each in its square, where a pixel is `metres`
 * wide. A tile that cannot be read is left out.
 */
export function paintMap(
  ctx: CanvasRenderingContext2D,
  tiles: readonly { bytes: Uint8Array; square: Square }[],
  metres: number,
): void {
  ctx.lineJoin = "round";
  const runways = new Map<string, Spot[][]>();
  for (const { bytes, square } of tiles) {
    let layers: Map<string, TileShape[]>;
    try {
      layers = vectorTile(bytes, LAYERS);
    } catch {
      continue;
    }
    const { left, top, side } = square;
    const spot = ([x, y]: Spot): [number, number] => [
      left + x * side,
      top + y * side,
    ];
    ctx.save();
    // What a tile has goes on beyond its edge, where the next one has it too
    ctx.beginPath();
    ctx.rect(left, top, side, side);
    ctx.clip();
    for (const look of LOOKS) {
      const shapes = (layers.get(look.layer) ?? []).filter(
        ({ tags }) => look.classes?.includes(String(tags["class"])) ?? true,
      );
      if (shapes.length > 0) paintLook(ctx, look, shapes, spot, metres);
    }
    ctx.restore();
    if (metres > MARKED_M) continue;
    for (const { area, lines, tags } of layers.get("aeroway") ?? []) {
      const { ref } = tags;
      if (area || tags["class"] !== "runway" || typeof ref !== "string") {
        continue;
      }
      runways.set(ref, [
        ...(runways.get(ref) ?? []),
        ...lines.map((line) => line.map(spot)),
      ]);
    }
  }
  runways.forEach((pieces, ref) => {
    for (const spots of apart(pieces, SAME_RUNWAY_M / metres)) {
      markRunway(ctx, ref, spots, metres);
    }
  });
}

/** Pieces no further beside each other than this (m) are of one runway */
const SAME_RUNWAY_M = 30;

/** The two of `spots` furthest from each other */
function endsOf(spots: readonly Spot[]): [a: Spot, b: Spot, length: number] {
  let [a, b] = [spots[0]!, spots[0]!];
  let long = 0;
  for (const from of spots) {
    for (const to of spots) {
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (length > long) [long, a, b] = [length, from, to];
    }
  }
  return [a, b, long];
}

/**
 * The spots of each runway among the `pieces` of all with one designator:
 * a field may have one of grass beside the paved one. Those in line with
 * each other, give or take `gap`, are of the same.
 */
function apart(pieces: readonly Spot[][], gap: number): Spot[][] {
  const runways: { spots: Spot[]; ends: ReturnType<typeof endsOf> }[] = [];
  const longest = pieces
    .map((spots) => ({ spots: [...spots], ends: endsOf(spots) }))
    .sort((a, b) => b.ends[2] - a.ends[2]);
  for (const piece of longest) {
    const same = runways.find(({ ends: [a, b, long] }) =>
      piece.spots.every(
        ([x, y]) =>
          Math.abs((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) <=
          gap * long,
      ),
    );
    if (same) same.spots.push(...piece.spots);
    else runways.push(piece);
  }
  return runways.map(({ spots }) => spots);
}

/** Draw all of one kind as one path, so what crosses does not add up */
function paintLook(
  ctx: CanvasRenderingContext2D,
  { classes, fill, stroke, metres: wide = 0, least = 0.8 }: Look,
  shapes: readonly TileShape[],
  spot: (at: Spot) => [number, number],
  metres: number,
): void {
  const trace = (areas: boolean): void => {
    ctx.beginPath();
    for (const { area, lines } of shapes) {
      if (area !== areas) continue;
      for (const line of lines) {
        line.forEach((at, index) =>
          index ? ctx.lineTo(...spot(at)) : ctx.moveTo(...spot(at)),
        );
        if (area) ctx.closePath();
      }
    }
  };
  if (fill) {
    trace(true);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(0.8, 1 / metres);
      ctx.stroke();
    }
  }
  if (!stroke || !wide) return;
  trace(false);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(least, wide / metres);
  ctx.stroke();
  if (classes?.includes("runway") && metres <= MARKED_M) {
    ctx.strokeStyle = ASPHALT;
    ctx.lineWidth = (wide - 2 * EDGE_M) / metres;
    ctx.stroke();
  }
}

/** "11/29", "07L/25R" */
const DESIGNATORS = /^(\d\d?[LCR]?)\/(\d\d?[LCR]?)$/;

/**
 * The markings of the runway whose pieces go through `spots`: the bars and
 * the designator at either end, somewhat larger than life, and the dashes
 * of the centre line. `ref` has both designators, in either order.
 */
function markRunway(
  ctx: CanvasRenderingContext2D,
  ref: string,
  spots: readonly Spot[],
  metres: number,
): void {
  const names = DESIGNATORS.exec(ref);
  if (!names) return;
  // Its ends are the two furthest apart
  const [a, b, length] = endsOf(spots);
  const long = length * metres;
  if (long < SHORTEST_M) return;
  const along = Math.atan2(b[1] - a[1], b[0] - a[0]);
  // The canvas has the north up: the heading of the way from a to b
  const heading = (along * 180) / Math.PI + 90;
  const off = (name: string): number =>
    Math.cos((Number.parseInt(name) * 10 - heading) * (Math.PI / 180));
  const [, one = "", other = ""] = names;
  const [first, last] = off(one) > off(other) ? [one, other] : [other, one];
  ctx.fillStyle = PAINT;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  for (const [end, name, turn] of [
    [a, first, Math.PI / 2],
    [b, last, -Math.PI / 2],
  ] as const) {
    ctx.save();
    // A unit is a metre, and up is down the runway
    ctx.translate(...end);
    ctx.rotate(along + turn);
    ctx.scale(1 / metres, 1 / metres);
    for (const side of [-1, 1]) {
      for (let bar = 0; bar < 4; bar++) {
        ctx.fillRect(side * (2.1 + bar * 3.1) - 0.9, -34, 1.8, 26);
      }
    }
    ctx.font = "700 26px Inter, sans-serif";
    ctx.fillText(name, 0, -44, 22);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(...a);
  ctx.rotate(along);
  ctx.scale(1 / metres, 1 / metres);
  for (let at = 84; at + 30 < long - 80; at += 50) {
    ctx.fillRect(at, -0.7, 30, 1.4);
  }
  ctx.restore();
}

/** A runway shorter than this (m) has no room for its markings */
const SHORTEST_M = 250;

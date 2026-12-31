/**
 * The slides of a story (features/story.ts), drawn on a canvas each.
 *
 * A slide is 1080 by 1920 pixels, the format of a phone's stories. They all
 * share one look, the map's: its navy for the ground, its heat for the
 * flights, the page's two typefaces. The words stand at the same heights on
 * every slide, with the label, the figure, the unit and the notes one under
 * the other, and only the artwork under them differs. What an app that
 * shows stories lays over them decides the rest: nothing is above TOP,
 * where the name of the account goes, and the captions end at ROW, above
 * the field for a reply. Only artwork that runs off the slide goes lower.
 *
 * The heat is the heatmap's (ui/heatmapPaint.ts): what the tracks add up to
 * goes through its colours, so a route flown once is blue and the home base
 * white. Three slides show their flights in space, where that is what they
 * are of: the cover and the circuits at the home base from the side, as
 * high as they were flown over their shadows, and the distance as a line
 * over a lit globe. The chart stays flat, which is how it reads. A canvas
 * has no blur in Safari (no `filter`), so wide faint strokes under narrow
 * ones stand in for it, and its letters cannot be spaced there (no
 * `letterSpacing`), so the spaced ones are set one by one.
 *
 * The flags are the site's own (features/countries.ts), which the viewer
 * loads and hands over: an emoji is another picture on every phone, and
 * none at all on Windows. So it does with the ground the cover lies on:
 * the map's satellite imagery (ui/satellite.ts), dimmed and cooled until
 * it is the map's ground and no photograph, and the relief of the 3D
 * view's elevation (ui/terrain.ts) as light and shade over it. A cover
 * drawn without them is the heat on the navy, like the other slides.
 */
import { isLand } from "../features/land";
import type {
  Story,
  StoryFlight,
  StorySlide,
  SlideId,
} from "../features/story";
import { codeOf, placeOf } from "../features/story";
import type { Airport } from "../types";
import { FEET_TO_METERS, NAUTICAL_MILES_TO_KM } from "../utils/constants";
import { countryDisplayName, formatNumber } from "../utils/formatters";
import {
  calculateDistance,
  DEGREES_TO_RADIANS,
  EARTH_CIRCUMFERENCE_M,
  METRES_PER_DEGREE,
} from "../utils/geometry";
import { HEATMAP_GRADIENT } from "./heatmapPaint";

export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;

const W = STORY_WIDTH;
const H = STORY_HEIGHT;
/** The margin of the words and of the artwork that keeps one */
export const M = 84;
/** Nothing is drawn above this: the account's name goes there */
const TOP = 250;
/** The baseline of the captions and of the labels of an axis */
const ROW = 1670;
/** Where the home base stands on the slides drawn around it */
const HUB_Y = 1250;

export const NAVY = "#0b111a";
export const BLUE = "#77cdff";
export const TEXT = "#f2f2f2";
export const MUTED = "#a3b4ca";
/** The notes under the unit: on a phone the muted grey is too dim for them */
const SOFT = "#c5d1e0";
const RULE = "#263341";
/** The ground's colour around letters and lines that cross the heat */
const HALO = "rgba(11,17,26,.9)";

/** The baselines of the words */
const LABEL_Y = TOP + 36;
const FIGURE_Y = TOP + 320;
const UNIT_Y = TOP + 462;
export const NOTE_Y = TOP + 544;
const NOTE_LINE = 58;
const FIGURE_SIZE = 320;

/** The heatmap's stops as numbers: density, red, green, blue and alpha */
const KM_PER_DEGREE = METRES_PER_DEGREE / 1000;

const HEAT = HEATMAP_GRADIENT.map(
  ([density, rgb, alpha]) =>
    [density, ...rgb.split(",").map(Number), alpha] as number[],
);

/**
 * The strokes one heat is made of, widest first: width and opacity. Each
 * adds to the ones under it, which is what a blur of the narrowest would do.
 */
const HEAT_STROKES: readonly (readonly [number, number])[] = [
  [56, 0.006],
  [38, 0.009],
  [24, 0.014],
  [14, 0.022],
  [8, 0.035],
  [4, 0.09],
  [2, 0.06],
];

type Ctx = CanvasRenderingContext2D;
/** Drawing that takes long, and lets the page answer at every `yield` */
type Steps = Generator<void, void>;
/** A tile of the imagery: its zoom, its column and its row */
export type StoryTile = readonly [zoom: number, column: number, row: number];

/**
 * Where the ground of the cover comes from: the map's satellite imagery,
 * which names the row before the column, and the 3D view's elevation. As
 * in ui/satellite.ts and ui/terrain.ts, which are another bundle's and so
 * not imported; a test holds each to its original.
 */
export const STORY_IMAGERY_URL =
  "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg";
export const STORY_ELEVATION_URL =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
/** The pixels to a side of a tile of the elevation */
export const ELEVATION_TILE = 256;

/** What the slides are drawn with beside the story, as the viewer loaded it */
export interface StoryAssets {
  /** The flags of the countries by their code */
  flags: ReadonlyMap<string, CanvasImageSource>;
  /** The imagery under the cover by tileKey; without it there is none */
  tiles: ReadonlyMap<string, ImageBitmap>;
  /** The elevation under the cover by tileKey, for its relief */
  elevation: ReadonlyMap<string, ImageBitmap>;
}
type StoryFlags = StoryAssets["flags"];

export const tileKey = ([zoom, column, row]: StoryTile): string =>
  `${zoom}/${column}/${row}`;
type Box = [left: number, top: number, right: number, bottom: number];
type Line = [x0: number, y0: number, x1: number, y1: number];
type Projection = (lat: number, lon: number) => [number, number];
/** As a Projection, of a point `km` above the ground */
type Projection3 = (lat: number, lon: number, km?: number) => [number, number];
/** A track with the kilometres each of its fixes is above the ground */
type Lifted = Pick<StoryFlight, "lat" | "lon"> & { up: number[] };
/** South, north, west and east */
type Bounds = [number, number, number, number];

interface Type {
  weight: number;
  size: number;
  mono?: boolean;
  /** Pixels between the letters */
  spacing?: number;
}

const LABEL: Type = { weight: 650, size: 34, spacing: 4 };
const UNIT: Type = { weight: 600, size: 54 };
const NOTE: Type = { weight: 450, size: 42 };
const SMALL: Type = { weight: 450, size: 36 };
// The words on a chart: its levels, and what a line of it is
const CHART: Type = { weight: 450, size: 30 };
// A title in capitals: a country under its airport, a chart's over it
const TITLE: Type = { weight: 650, size: 25, spacing: 3 };
const STRONG: Type = { weight: 600, size: 40 };
// IBM Plex Mono ships at 500 alone (see static/styles.css)
const CODE: Type = { weight: 500, size: 38, mono: true };

function fontOf(type: Type): string {
  const family = type.mono ? '"IBM Plex Mono", monospace' : "Inter, sans-serif";
  return `${type.weight} ${type.size}px ${family}`;
}

/** The width of `text` in `type`, its spacing included */
export function widthOf(ctx: Ctx, text: string, type: Type): number {
  ctx.font = fontOf(type);
  const spacing = type.spacing ?? 0;
  if (!spacing) return ctx.measureText(text).width;
  let width = -spacing;
  for (const glyph of text) width += ctx.measureText(glyph).width + spacing;
  return width;
}

/**
 * Set `text` at (x, y) and say how wide it came out. With `halo` the
 * ground's colour goes around its letters, which keeps them off the heat.
 */
export function put(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  type: Type,
  color: string | CanvasGradient,
  align: "left" | "center" | "right" = "left",
  halo = false,
): number {
  const width = widthOf(ctx, text, type);
  const spacing = type.spacing ?? 0;
  const parts = spacing ? [...text] : [text];
  const each = (draw: (part: string, at: number) => void): void => {
    let at =
      align === "right" ? x - width : align === "center" ? x - width / 2 : x;
    for (const part of parts) {
      draw(part, at);
      at += ctx.measureText(part).width + spacing;
    }
  };
  ctx.textAlign = "left";
  if (halo) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 9;
    each((part, at) => ctx.strokeText(part, at, y));
  }
  ctx.fillStyle = color;
  each((part, at) => ctx.fillText(part, at, y));
  return width;
}

/** What a break that is not after a comma costs, in pixels of evenness */
const BREAK_IN_PHRASE = 120;

/**
 * `text` in lines no wider than the column of the words. What takes two
 * lines breaks where they come out most even, after a comma rather than
 * within a phrase; longer text fills its lines one after the other.
 */
function wrap(ctx: Ctx, text: string, type: Type): string[] {
  const column = W - 2 * M;
  const parts = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of parts) {
    const longer = line ? line + " " + word : word;
    if (line && widthOf(ctx, longer, type) > column) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  lines.push(line);
  if (lines.length !== 2) return lines;
  let best = lines;
  let least = Infinity;
  for (let at = 1; at < parts.length; at++) {
    const pair = [parts.slice(0, at).join(" "), parts.slice(at).join(" ")];
    const [upper, lower] = pair.map((part) => widthOf(ctx, part, type));
    const widest = Math.max(upper ?? 0, lower ?? 0);
    const cost = widest + (parts[at - 1]?.endsWith(",") ? 0 : BREAK_IN_PHRASE);
    if (widest <= column && cost < least) {
      least = cost;
      best = pair;
    }
  }
  return best;
}

/** The caption of a slide, its last line on ROW; says how many lines it took */
function caption(ctx: Ctx, text: string | undefined, draw = true): number {
  if (!text) return 0;
  const lines = wrap(ctx, text, SMALL);
  if (draw) {
    // A name is not broken (see whole in features/story.ts), however long
    lines.forEach((line, index) =>
      put(
        ctx,
        line,
        M,
        ROW - (lines.length - 1 - index) * 46,
        inColumn(ctx, line, SMALL),
        MUTED,
      ),
    );
  }
  return lines.length;
}

/** `type` as large as lets `text` fit into `width`, the column's by default */
function inColumn(ctx: Ctx, text: string, type: Type, width = W - 2 * M): Type {
  const part = width / widthOf(ctx, text, type);
  const { size, spacing = 0 } = type;
  return part < 1
    ? { ...type, size: size * part, spacing: spacing * part }
    : type;
}

/** The words of a slide, its notes in the lines they were wrapped to */
export function words(
  ctx: Ctx,
  slide: Pick<StorySlide, "label" | "figure" | "unit">,
  notes: readonly string[],
): void {
  const label = slide.label.toUpperCase();
  put(ctx, label, M, LABEL_Y, inColumn(ctx, label, LABEL), BLUE);
  // The figure fills the column at most, and is as tight as large type wants
  const full: Type = {
    weight: 760,
    size: FIGURE_SIZE,
    spacing: -FIGURE_SIZE * 0.045,
  };
  const size = Math.min(
    FIGURE_SIZE,
    (FIGURE_SIZE * (W - 2 * M)) / widthOf(ctx, slide.figure, full),
  );
  const shade = ctx.createLinearGradient(
    0,
    FIGURE_Y - size * 0.74,
    0,
    FIGURE_Y,
  );
  shade.addColorStop(0.4, "#fff");
  shade.addColorStop(1, "#bfe4ff");
  put(
    ctx,
    slide.figure,
    M - size * 0.055,
    FIGURE_Y,
    { weight: 760, size, spacing: -size * 0.045 },
    shade,
  );
  put(ctx, slide.unit, M, UNIT_Y, inColumn(ctx, slide.unit, UNIT), TEXT);
  notes.forEach((note, index) =>
    put(
      ctx,
      note,
      M,
      NOTE_Y + index * NOTE_LINE,
      inColumn(ctx, note, NOTE),
      SOFT,
    ),
  );
}

/**
 * The largest of `values`, or `floor` where none is larger. Not
 * Math.max(...values): a long flight has more fixes than a call takes
 * arguments.
 */
function highestOf(values: readonly number[], floor = -Infinity): number {
  let highest = floor;
  for (const value of values) if (value > highest) highest = value;
  return highest;
}

/** The smallest of `values` (see highestOf) */
function lowestOf(values: readonly number[]): number {
  let lowest = Infinity;
  for (const value of values) if (value < lowest) lowest = value;
  return lowest;
}

/**
 * A difference of two longitudes by the shorter way round, so that flights
 * on both sides of the 180th meridian are neighbours and not a world apart
 */
const turned = (degrees: number): number =>
  ((((degrees + 180) % 360) + 360) % 360) - 180;

/**
 * The longitude opposite the widest gap that no step of `tracks` passes
 * over, within half a turn of the first of them. Counted from there, the
 * map is cut where nobody flew, whichever flight comes first.
 */
function middleOf(tracks: readonly Pick<StoryFlight, "lat" | "lon">[]): number {
  const over = new Uint8Array(360);
  for (const { lon } of tracks) {
    lon.forEach((to, index) => {
      const from = to - turned(to - (lon[index - 1] ?? to));
      const east = Math.max(from, to);
      for (let at = Math.floor(Math.min(from, to)); at <= east; at++) {
        over[((at % 360) + 360) % 360] = 1;
      }
    });
  }
  let [gap, widest, end] = [0, 0, 0];
  // Twice around, for a gap over the end of the first
  for (let at = 0; at < 720; at++) {
    gap = over[at % 360] ? 0 : gap + 1;
    if (gap > widest && gap <= 360) [widest, end] = [gap, at + 1];
  }
  const first = tracks.find((track) => track.lon.length)?.lon[0] ?? 0;
  return widest ? first + turned(end - widest / 2 + 180 - first) : first;
}

/**
 * The bounds of `tracks`. The longitudes are counted from the middle of
 * what `flights` pass over (see middleOf), so east may lie past 180°: the
 * projections below take what they draw the same way round.
 */
function boundsOf(
  tracks: readonly Pick<StoryFlight, "lat" | "lon">[],
  flights = tracks,
): Bounds {
  const bounds: Bounds = [90, -90, Infinity, -Infinity];
  const from = middleOf(flights);
  for (const track of tracks) {
    track.lat.forEach((lat, index) => {
      const lon = from + turned((track.lon[index] ?? 0) - from);
      bounds[0] = Math.min(bounds[0], lat);
      bounds[1] = Math.max(bounds[1], lat);
      bounds[2] = Math.min(bounds[2], lon);
      bounds[3] = Math.max(bounds[3], lon);
    });
  }
  return bounds;
}

/** North up, `scale` pixels to a degree of latitude, (lat, lon) at (x, y) */
function centred(
  lat: number,
  lon: number,
  x: number,
  y: number,
  scale: number,
): Projection {
  const east = Math.cos(lat * DEGREES_TO_RADIANS) * scale;
  return (la, lo) => [x + turned(lo - lon) * east, y - (la - lat) * scale];
}

/** Bounds are fitted as if they were at least this many degrees across */
const LEAST_EXTENT = 0.05;

/** The pixels to a degree of latitude at which `bounds` fill w by h */
function scaleToFit(bounds: Bounds, w: number, h: number): number {
  const [south, north, west, east] = bounds;
  const k = Math.cos(((south + north) / 2) * DEGREES_TO_RADIANS);
  // Airports at one place have no extent to fit, and no scale that would
  // leave the flights around them on the slide
  return Math.min(
    w / (Math.max(east - west, LEAST_EXTENT) * k),
    h / Math.max(north - south, LEAST_EXTENT),
  );
}

/** North up, `bounds` fitted into w by h around (x, y) */
function fitted(
  bounds: Bounds,
  x: number,
  y: number,
  w: number,
  h: number,
): Projection {
  return centred(
    (bounds[0] + bounds[1]) / 2,
    (bounds[2] + bounds[3]) / 2,
    x,
    y,
    scaleToFit(bounds, w, h),
  );
}

/**
 * Whether a step of a track goes off one side of the map and on at the
 * other: it is drawn the other way than it was flown, across the slide.
 * Flights around the world do, whatever the middle of the map.
 */
const wraps = (lon0: number, lon1: number, x0: number, x1: number): boolean =>
  Math.abs(x1 - x0) > W / 2 && turned(lon1 - lon0) * (x1 - x0) < 0;

/** A track as one path; fixes within a pixel of the last one are left out */
function trace(
  ctx: Ctx,
  track: Pick<StoryFlight, "lat" | "lon">,
  project: Projection,
  at?: (index: number) => [number, number],
): void {
  ctx.beginPath();
  let lastX = NaN;
  let lastY = NaN;
  let lastLon = NaN;
  const end = track.lat.length - 1;
  track.lat.forEach((lat, index) => {
    const lon = track.lon[index] ?? 0;
    const [x, y] = at ? at(index) : project(lat, lon);
    if (index === 0 || wraps(lastLon, lon, lastX, x)) ctx.moveTo(x, y);
    else if (index < end && Math.abs(x - lastX) + Math.abs(y - lastY) < 1)
      return;
    else ctx.lineTo(x, y);
    lastX = x;
    lastY = y;
    lastLon = lon;
  });
  ctx.stroke();
}

/**
 * The ground seen from the south and from above, `pitch` from straight
 * down: what is further north is further away and smaller, and what is
 * `km` up stands that much over its place on the ground. `scale` is the
 * pixels to a kilometre at (lat, lon), which is drawn at (x, y), and `eye`
 * how far the eye is from there in pixels. `turn` takes a longitude the
 * shorter way round from there.
 */
function tilted(
  lat: number,
  lon: number,
  x: number,
  y: number,
  scale: number,
  pitch: number,
  eye = 2600,
  turn = turned,
): Projection3 {
  const east = Math.cos(lat * DEGREES_TO_RADIANS) * KM_PER_DEGREE * scale;
  const north = KM_PER_DEGREE * scale;
  const sin = Math.sin(pitch);
  const cos = Math.cos(pitch);
  return (la, lo, km = 0) => {
    const n = (la - lat) * north;
    const up = km * scale;
    const size = eye / (eye + n * sin - up * cos);
    return [x + turn(lo - lon) * east * size, y - (n * cos + up * sin) * size];
  };
}

/** The kilometres each fix of a flight is above the lowest of them */
function heights(flight: StoryFlight): number[] {
  const low = lowestOf(flight.alt);
  return flight.alt.map((feet) => ((feet - low) * FEET_TO_METERS) / 1000);
}

/** A track `lift` times as high as it was flown, or its shadow at 0 */
function trace3(
  ctx: Ctx,
  track: Lifted,
  project: Projection3,
  lift: number,
): void {
  trace(
    ctx,
    track,
    (lat, lon) => project(lat, lon, 0),
    (index) =>
      project(
        track.lat[index] ?? 0,
        track.lon[index] ?? 0,
        (track.up[index] ?? 0) * lift,
      ),
  );
}

/**
 * The ground under tracks seen from the side: the shadow of each, and a
 * curtain from every `step`th fix of it down to the shadow
 */
function ground(
  ctx: Ctx,
  lifted: readonly Lifted[],
  project: Projection3,
  lift: number,
  curtain: string,
  fixes = 400,
): void {
  ctx.lineJoin = ctx.lineCap = "round";
  for (const [color, width] of [
    ["rgba(6,10,16,.5)", 8],
    ["rgba(52,92,150,.6)", 2.5],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (const track of lifted) trace3(ctx, track, project, 0);
  }
  ctx.fillStyle = curtain;
  for (const track of lifted) {
    const step = Math.max(1, Math.floor(track.lat.length / fixes));
    for (let at = step; at < track.lat.length; at += step) {
      const [lat0 = 0, lon0 = 0, up0 = 0] = [
        track.lat[at - step],
        track.lon[at - step],
        track.up[at - step],
      ];
      const [lat1 = 0, lon1 = 0, up1 = 0] = [
        track.lat[at],
        track.lon[at],
        track.up[at],
      ];
      const from = project(lat0, lon0);
      const to = project(lat1, lon1);
      if (wraps(lon0, lon1, from[0], to[0])) continue;
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...project(lat0, lon0, up0 * lift));
      ctx.lineTo(...project(lat1, lon1, up1 * lift));
      ctx.lineTo(...to);
      ctx.fill();
    }
  }
}

/** A fade of the ground's colour down the slide, from y0 to y1 */
function fade(ctx: Ctx, y0: number, y1: number, a0: number, a1: number): void {
  const gradient = ctx.createLinearGradient(0, y0, 0, y1);
  gradient.addColorStop(0, `rgba(11,17,26,${a0})`);
  gradient.addColorStop(1, `rgba(11,17,26,${a1})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, y0, W, y1 - y0);
}

/** Keep the words clear of artwork that fills the slide */
function clearWords(ctx: Ctx, to: number): void {
  ctx.fillStyle = "rgba(11,17,26,.92)";
  ctx.fillRect(0, 0, W, to);
  fade(ctx, to, to + 190, 0.92, 0);
}

/**
 * The heat of the map: what `draw` strokes adds up, and the sum goes
 * through the heatmap's colours. At the size of the slide: at half of it
 * and scaled up, the lines came out soft. `width` scales the strokes
 * and `gain` their weight, for a slide whose lines are few. A step
 * is one stroke of all the lines (see slideSteps).
 */
function* heat(
  ctx: Ctx,
  draw: (scratch: Ctx) => void,
  width = 1,
  gain = 1,
): Steps {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const scratch = canvas.getContext("2d", { willReadFrequently: true });
  if (!scratch) return;
  try {
    scratch.globalCompositeOperation = "lighter";
    scratch.lineJoin = scratch.lineCap = "round";
    scratch.strokeStyle = "#fff";
    for (const [stroke, opacity] of HEAT_STROKES) {
      scratch.lineWidth = stroke * width;
      scratch.globalAlpha = Math.min(1, opacity * gain);
      draw(scratch);
      // A canvas only notes down what is drawn: read, it draws it now
      scratch.getImageData(0, 0, 1, 1);
      yield;
    }
    const image = scratch.getImageData(0, 0, W, H);
    const data = image.data;
    for (let at = 0; at < data.length; at += 4) {
      const density = ((data[at + 3] ?? 0) / 255) ** 1.55;
      let stop = 1;
      while (stop < HEAT.length - 1 && (HEAT[stop]?.[0] ?? 1) < density) stop++;
      const from = HEAT[stop - 1] ?? [];
      const to = HEAT[stop] ?? [];
      const f = from[0] ?? 0;
      const share = Math.min(1, (density - f) / ((to[0] ?? 1) - f));
      const mix = (channel: number): number =>
        (from[channel] ?? 0) +
        ((to[channel] ?? 0) - (from[channel] ?? 0)) * share;
      data[at] = mix(1);
      data[at + 1] = mix(2);
      data[at + 2] = mix(3);
      // The faintest of it fades out rather than ending on an edge
      data[at + 3] = 255 * mix(4) * Math.min(1, density / 0.002);
    }
    scratch.putImageData(image, 0, 0);
    ctx.drawImage(canvas, 0, 0);
  } finally {
    // Closed while it was drawn as well
    letGo(canvas);
  }
}

/**
 * Give the memory of a canvas back, 8 MB at the size of a slide: a phone
 * has it for a few of them, and Safari frees them late
 */
function letGo(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0;
}

const tracks =
  (flights: readonly Pick<StoryFlight, "lat" | "lon">[], project: Projection) =>
  (ctx: Ctx): void => {
    for (const flight of flights) trace(ctx, flight, project);
  };

const CITY: Type = { weight: 550, size: 38 };

/** A label in a box keeps this far from the sides of the slide */
const CHIP_EDGE = 24;
/** What the box of a label adds to its width */
const CHIP_PAD = 30;

/**
 * The box of a label in `type` whose middle is at (x, y), or as near to it
 * as the slide has room: what it names may be at the side of the picture
 */
function chipBox(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  type: Type,
): Box {
  const half =
    (Math.min(widthOf(ctx, text, type), W - 2 * CHIP_EDGE - CHIP_PAD) +
      CHIP_PAD) /
    2;
  const middle = Math.max(CHIP_EDGE + half, Math.min(W - CHIP_EDGE - half, x));
  return [middle - half, y - 29, middle + half, y + 29];
}

/** A label in a box: the home base's blue, the one a note speaks of white */
function chip(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  kind: "home" | "noted",
  type: Type = CODE,
): void {
  const [left, upper, right, lower] = chipBox(ctx, text, x, y, type);
  ctx.beginPath();
  ctx.roundRect(left, upper, right - left, lower - upper, 11);
  ctx.fillStyle = kind === "home" ? BLUE : "#fff";
  ctx.fill();
  put(
    ctx,
    text,
    (left + right) / 2,
    y + 13,
    inColumn(ctx, text, type, right - left - CHIP_PAD),
    NAVY,
    "center",
  );
}

/** How far under the dot of the home base the middle of its box is */
const CHIP_UNDER = 64;

/** The room the box of the home base's code takes under its dot at `at` */
const homeChipBox = (
  ctx: Ctx,
  code: string,
  at: readonly [number, number],
): Box => chipBox(ctx, code, at[0], at[1] + CHIP_UNDER, CODE);

function dot(ctx: Ctx, x: number, y: number, radius = 10): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = NAVY;
  ctx.stroke();
}

/** The line an axis stands on */
function axis(ctx: Ctx, y: number): void {
  ctx.fillStyle = RULE;
  ctx.fillRect(M, y, W - 2 * M, 2);
}

/** Whether two boxes keep `x` and `y` pixels apart */
const apart = (a: Box, b: Box, x: number, y: number): boolean =>
  a[2] + x < b[0] || a[0] - x > b[2] || a[3] + y < b[1] || a[1] - y > b[3];

/** How far a point is from a box, 0 inside it */
const away = ([x, y]: readonly [number, number], box: Box): number =>
  Math.hypot(
    Math.max(box[0] - x, 0, x - box[2]),
    Math.max(box[1] - y, 0, y - box[3]),
  );

const CODE_ON_MAP: Type = { ...CODE, size: 30 };

/**
 * The airports the cover shows by their codes, each beside its dot where
 * nothing else is and off what has `taken` its place, or a little further
 * off on a tick where the dots are close; the home base's is in its box
 * under it. An airport the picture cuts off or that box covers is not
 * shown, nor is one whose code finds no room: a dot nobody can name says
 * nothing, and the destinations have a slide of their own. Only an airport
 * that has no code is a dot alone, and one of the `pinned`, which a flag
 * stands on.
 */
function airportCodes(
  ctx: Ctx,
  story: Story,
  project: Projection,
  top: number,
  bottom: number,
  taken: readonly Box[],
  pinned: readonly (readonly [number, number])[],
): void {
  const { home } = story;
  const homeAt = home && project(home.lat, home.lon);
  const homeBox = home && homeAt && homeChipBox(ctx, codeOf(home), homeAt);
  const shown = story.airports
    .filter((airport) => airport !== home)
    .map((airport) => ({ airport, at: project(airport.lat, airport.lon) }))
    .filter(
      ({ at }) =>
        at[0] > 40 &&
        at[0] < W - 40 &&
        at[1] > top &&
        at[1] < bottom &&
        // Not half a dot at the edge of the box
        !(homeBox && away(at, homeBox) < 8),
    );
  const boxes: Box[] = homeBox ? [...taken, homeBox] : [...taken];
  const labels: [code: string, x: number, y: number][] = [];
  const ticks: Line[] = [];
  const named = new Set<Airport>();
  for (const { airport, at } of shown) {
    const [x, y] = at;
    if (!airport.code) continue;
    const half = widthOf(ctx, airport.code, CODE_ON_MAP) / 2;
    const beside = half + 20;
    const corner = half + 16;
    const far = half + 46;
    for (const [dx, dy, ticked] of [
      [beside, 0],
      [-beside, 0],
      [0, -34],
      [0, 38],
      [corner, -28],
      [-corner, -28],
      [corner, 30],
      [-corner, 30],
      [0, -66, true],
      [0, 70, true],
      [far, -52, true],
      [-far, -52, true],
      [far, 54, true],
      [-far, 54, true],
      [beside + 40, 0, true],
      [-beside - 40, 0, true],
    ] as const) {
      const box: Box = [
        x + dx - half - 6,
        y + dy - 19,
        x + dx + half + 6,
        y + dy + 19,
      ];
      const tick: Line = [
        x,
        y,
        Math.max(box[0], Math.min(box[2], x)),
        Math.max(box[1], Math.min(box[3], y)),
      ];
      if (
        box[0] >= 24 &&
        box[2] <= W - 24 &&
        box[1] >= top &&
        box[3] <= bottom &&
        boxes.every(
          (other) =>
            apart(box, other, 0, 0) && !(ticked && cuts(tick, other, 2)),
        ) &&
        ticks.every((other) => !cuts(other, box, 2)) &&
        shown.every(
          (other) =>
            other.at === at ||
            (away(other.at, box) > 8 &&
              !(
                ticked &&
                cuts(
                  tick,
                  [other.at[0], other.at[1], other.at[0], other.at[1]],
                  10,
                )
              )),
        ) &&
        (!homeAt || away(homeAt, box) > 8)
      ) {
        boxes.push(box);
        labels.push([airport.code, x + dx, y + dy + 10.5]);
        if (ticked) ticks.push(tick);
        named.add(airport);
        break;
      }
    }
  }
  leaders(ctx, ticks);
  for (const { airport, at } of shown) {
    if (
      named.has(airport) ||
      !airport.code ||
      pinned.some((pin) => pin[0] === at[0] && pin[1] === at[1])
    ) {
      dot(ctx, at[0], at[1], 8);
    }
  }
  for (const [code, x, y] of labels) {
    put(ctx, code, x, y, CODE_ON_MAP, TEXT, "center", true);
  }
  if (home && homeAt) {
    dot(ctx, homeAt[0], homeAt[1], 13);
    chip(ctx, codeOf(home), homeAt[0], homeAt[1] + CHIP_UNDER, "home");
  }
}

/** The lines from dots to what names them, light on a halo of the ground */
function leaders(ctx: Ctx, lines: readonly Line[]): void {
  ctx.lineCap = "round";
  for (const line of lines) {
    for (const [color, width] of [
      [HALO, 6],
      ["rgba(214,232,255,.85)", 2],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(line[0], line[1]);
      ctx.lineTo(line[2], line[3]);
      ctx.stroke();
    }
  }
}

/** Around an airport's dot, nearest first: how far off its name may go */
const LABEL_RINGS = [34, 58, 86, 120, 160, 206, 258, 316];
/** In eighths of a half turn from due east: beside the dot before above it */
const LABEL_TURNS = [0, 8, -4, 4, -2, 2, -6, 6, -1, 1, -7, 7, -3, 3, -5, 5];
/** A name wider than this goes on two lines, which are this far apart */
const NAME_WIDTH = 250;
const NAME_LINE = 38;
/** A name keeps this far from the sides of the slide */
const NAME_EDGE = 36;
/** A name whose line passes another's dot costs as one this much further */
const NAME_DETOUR = 200;
/** How far a name keeps off the dot of the home base, which shines */
const NAME_HUB = 34;
/** In how many orders the names are laid out besides the sorted ones */
const NAME_SHUFFLES = 24;
/**
 * Up to how many names all those orders are tried for. A layout takes the
 * square of its names in time, so more of them get fewer orders, down to
 * one: a history of a hundred airports would hold a phone for seconds.
 */
const NAMES_IN_EVERY_ORDER = 40;

const PLACE: Type = { weight: 550, size: 32 };

/**
 * A name on one line, or a long one on two: broken after the space, hyphen
 * or slash that leaves the two most alike
 */
function nameLines(ctx: Ctx, name: string): string[] {
  let lines = [name];
  let width = widthOf(ctx, name, PLACE);
  if (width <= NAME_WIDTH) return lines;
  for (const match of name.matchAll(/[ /-]/g)) {
    const at = match.index + (match[0] === " " ? 0 : 1);
    const broken = [name.slice(0, at), name.slice(at).trim()];
    const widest = Math.max(...broken.map((line) => widthOf(ctx, line, PLACE)));
    if (widest < width) {
      width = widest;
      lines = broken;
    }
  }
  return lines;
}

/** Whether a line comes within `margin` of a box between its two ends */
function cuts([x0, y0, x1, y1]: Line, box: Box, margin = 4): boolean {
  const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 6));
  for (let step = 1; step < steps; step++) {
    const x = x0 + ((x1 - x0) * step) / steps;
    const y = y0 + ((y1 - y0) * step) / steps;
    if (
      x > box[0] - margin &&
      x < box[2] + margin &&
      y > box[1] - margin &&
      y < box[3] + margin
    ) {
      return true;
    }
  }
  return false;
}

/** `items` in an order that `seed` decides, the same on every visit */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let last = out.length - 1; last > 0; last--) {
    state = (state * 16807) % 2147483647;
    const other = state % (last + 1);
    [out[last], out[other]] = [out[other] as T, out[last] as T];
  }
  return out;
}

/**
 * The airports of the slide by the name of their place. An airport abroad
 * has its country under its name, and so has the home base, which says
 * where abroad begins and stands in a box.
 *
 * A name goes as near its dot as it finds room, on a line to it that goes
 * through no other name; a line past another airport's dot is a last
 * resort. Who is placed first gets the best place, so the names are laid
 * out in a number of orders, and the one that keeps them nearest their
 * dots is drawn.
 */
function airportNames(
  ctx: Ctx,
  story: Story,
  project: Projection,
  top: number,
  bottom: number,
): void {
  const { home } = story;
  const dots = story.airports.map((airport) =>
    project(airport.lat, airport.lon),
  );
  const names = story.airports.map((airport, index) => {
    const lines = nameLines(ctx, placeOf(airport));
    const abroad = airport === home || airport.country !== home?.country;
    const country =
      abroad && airport.country
        ? countryDisplayName(airport.country).toUpperCase()
        : "";
    const boxed = airport === home;
    return {
      airport,
      at: dots[index] ?? [0, 0],
      lines,
      country,
      boxed,
      width:
        Math.max(
          ...lines.map((line) => widthOf(ctx, line, PLACE)),
          country ? widthOf(ctx, country, TITLE) : 0,
        ) + (boxed ? 36 : 16),
      height:
        lines.length * NAME_LINE + 4 + (country ? 38 : 0) + (boxed ? 14 : 0),
    };
  });
  type Name = (typeof names)[number];
  interface Seat {
    box: Box;
    /** From the dot to the nearest point of the box */
    line: Line;
    /** How far the box is from the dot, a detour counted in */
    off: number;
  }
  /** The nearest free place of a name among those taken */
  const seat = (name: Name, taken: readonly Seat[]): Seat | null => {
    const [x, y] = name.at;
    const others = dots.filter((dot) => dot !== name.at);
    const hub = home ? dots[story.airports.indexOf(home)] : undefined;
    for (const clean of [true, false]) {
      for (const ring of LABEL_RINGS) {
        for (const turn of LABEL_TURNS) {
          const angle = (turn * Math.PI) / 8;
          const cx = Math.max(
            NAME_EDGE + name.width / 2,
            Math.min(
              W - NAME_EDGE - name.width / 2,
              x + Math.cos(angle) * (ring + name.width / 2),
            ),
          );
          const cy = y + Math.sin(angle) * (ring + name.height / 2);
          const box: Box = [
            cx - name.width / 2,
            cy - name.height / 2,
            cx + name.width / 2,
            cy + name.height / 2,
          ];
          const off = away(name.at, box);
          if (off < 10 || box[1] < top || box[3] > bottom) continue;
          const line: Line = [
            x,
            y,
            Math.max(box[0], Math.min(box[2], x)),
            Math.max(box[1], Math.min(box[3], y)),
          ];
          if (
            taken.every(
              (other) =>
                apart(box, other.box, 6, 4) &&
                !cuts(line, other.box) &&
                !cuts(other.line, box),
            ) &&
            others.every(
              (dot) =>
                away(dot, box) > (dot === hub ? NAME_HUB : 12) &&
                !(clean && cuts(line, [dot[0], dot[1], dot[0], dot[1]], 12)),
            )
          ) {
            return { box, line, off: clean ? off : off + NAME_DETOUR };
          }
        }
      }
    }
    return null;
  };
  const lay = (
    order: readonly Name[],
  ): { seats: Map<Name, Seat>; cost: number } => {
    const seats = new Map<Name, Seat>();
    let cost = 0;
    for (const name of order) {
      const found = seat(name, [...seats.values()]);
      if (found) seats.set(name, found);
      cost += found ? found.off * found.off : 1e6;
    }
    return { seats, cost };
  };
  const first = names.filter((name) => name.boxed);
  const rest = names.filter((name) => !name.boxed);
  const by = (key: (name: Name) => number): Name[] =>
    [...rest].sort((a, b) => key(a) - key(b));
  const far = ({ airport }: Name): number =>
    home
      ? calculateDistance([home.lat, home.lon], [airport.lat, airport.lon])
      : 0;
  const { seats } = [
    rest,
    by((name) => -far(name)),
    by(far),
    by((name) => name.airport.lon),
    by((name) => -name.airport.lon),
    by((name) => name.airport.lat),
    by((name) => -name.airport.lat),
    ...Array.from({ length: NAME_SHUFFLES }, (_, index) =>
      shuffled(rest, index + 1),
    ),
  ]
    .slice(
      0,
      Math.max(
        1,
        ((7 + NAME_SHUFFLES) * NAMES_IN_EVERY_ORDER ** 2) / names.length ** 2,
      ),
    )
    .map((order) => lay([...first, ...order]))
    .reduce((best, next) => (next.cost < best.cost ? next : best));

  leaders(
    ctx,
    [...seats.values()].map(({ line }) => line),
  );
  for (const { at, boxed } of names) dot(ctx, at[0], at[1], boxed ? 14 : 9);
  for (const [name, { box }] of seats) {
    const { boxed } = name;
    const cx = (box[0] + box[2]) / 2;
    const baseline = box[1] + (boxed ? 39 : 32);
    if (boxed) {
      ctx.beginPath();
      ctx.roundRect(box[0], box[1], box[2] - box[0], box[3] - box[1], 12);
      ctx.fillStyle = BLUE;
      ctx.fill();
    }
    name.lines.forEach((line, index) =>
      put(
        ctx,
        line,
        cx,
        baseline + index * NAME_LINE,
        PLACE,
        boxed ? NAVY : TEXT,
        "center",
        !boxed,
      ),
    );
    if (name.country) {
      put(
        ctx,
        name.country,
        cx,
        baseline + (name.lines.length - 1) * NAME_LINE + 36,
        TITLE,
        boxed ? "#1d3a57" : BLUE,
        "center",
        !boxed,
      );
    }
  }
}

type Vector = [number, number, number];

const toVector = (lat: number, lon: number): Vector => [
  Math.cos(lat * DEGREES_TO_RADIANS) * Math.cos(lon * DEGREES_TO_RADIANS),
  Math.cos(lat * DEGREES_TO_RADIANS) * Math.sin(lon * DEGREES_TO_RADIANS),
  Math.sin(lat * DEGREES_TO_RADIANS),
];
const along = (a: Vector, b: Vector, angle: number): Vector => [
  a[0] * Math.cos(angle) + b[0] * Math.sin(angle),
  a[1] * Math.cos(angle) + b[1] * Math.sin(angle),
  a[2] * Math.cos(angle) + b[2] * Math.sin(angle),
];
const dotProduct = (a: Vector, b: Vector): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The kilometres of the Earth's radius the arc of the globe goes by */
const EARTH_RADIUS_KM = 6371;
/** How high over the globe the arc flies half way, of the globe's radius */
const GLOBE_LIFT = 0.13;
/** How far the globe is turned off the arc, so that the arc curves */
const GLOBE_TILT = 28 * DEGREES_TO_RADIANS;

/** Cumulative kilometres along a flight, a value per fix */
function distances(flight: StoryFlight): number[] {
  let km = 0;
  return flight.lat.map((lat, index) => {
    if (index > 0) {
      km += calculateDistance(
        [flight.lat[index - 1] ?? lat, flight.lon[index - 1] ?? 0],
        [lat, flight.lon[index] ?? 0],
      );
    }
    return km;
  });
}

/**
 * How far to either side the ground under a flight is evened out, of the
 * length of the flight
 */
const TERRAIN_SMOOTH = 0.008;

/** The steps of an axis in nautical miles: two to five labels on it */
function axisStep(nm: number): number {
  return (
    [10, 25, 50, 100, 250, 500, 1000].find((step) => nm / step <= 5) ?? 2500
  );
}

/** How far the eye of the cover is from the middle of its ground, in pixels */
const COVER_EYE = 3200;
/** How far from straight down the cover and the circuits are seen */
const COVER_PITCH = 50 * DEGREES_TO_RADIANS;
const CIRCUIT_PITCH = 58 * DEGREES_TO_RADIANS;
/** How far over the ground the cover draws its highest fix, in pixels */
const COVER_LIFT_PX = 150;
/** The ground of the cover begins this far under its words */
const COVER_GAP = 50;
/** The flights of the cover keep this far from its sides, and above this */
const COVER_SIDE = 44;
const COVER_LOW = 1760;
/** How many fixes of a flight the framing of the cover looks at */
const COVER_FIXES = 200;
/** The cover asks for no more tiles than this, at a zoom between these */
const COVER_TILES = 48;
const TILE_ZOOMS = [1, 11] as const;
/** Mercator's tiles end at this latitude */
const TILE_LATITUDE = 85;
/** The strips a tile is drawn in, of this many of its rows each */
const TILE_STRIP = 8;
/** Metres to a pixel of a tile at zoom 0, on the equator */
const TILE_METRES = EARTH_CIRCUMFERENCE_M / 256;

/** The year of the mosaic, which is in its address */
const IMAGERY_YEAR = /cloudless-(\d{4})/.exec(STORY_IMAGERY_URL)?.[1] ?? "";
/**
 * The credit of the imagery, as its licence (CC BY-NC-SA 4.0) asks for it
 * and as the map shows it (ui/satellite.ts), and the one of the elevation
 * (ui/terrain.ts)
 */
export const IMAGERY_CREDIT = [
  "Imagery: EOxCloudless (cloudless.eox.at) by EOX IT Services GmbH,",
  `contains modified Copernicus Sentinel data ${IMAGERY_YEAR}, CC BY-NC-SA 4.0.`,
];
export const RELIEF_CREDIT = "Elevation: Terrain Tiles (Mapzen and others)";
export const CREDIT: Type = { weight: 450, size: 22 };

/** How the cover sees the flights */
interface CoverView {
  /** What stands in the middle, where on the slide, at how many px a km */
  lat: number;
  lon: number;
  x: number;
  y: number;
  scale: number;
  /** How many times as high as it was flown a fix is drawn */
  lift: number;
  /** Where the ground begins */
  top: number;
  lifted: Lifted[];
}

const coverProjection = (
  { lat, lon, x, y, scale }: CoverView,
  turn = turned,
): Projection3 => tilted(lat, lon, x, y, scale, COVER_PITCH, COVER_EYE, turn);

/**
 * The view of the cover: every flight in full, from the side, as large as
 * the ground under the words at `top` takes them with what they stand over
 * it. The highest fix stands COVER_LIFT_PX over the ground at any scale,
 * so the scale is searched for: the largest at which the flights and their
 * shadows still fit.
 */
function coverView(story: Story, top: number): CoverView {
  const bounds = boundsOf(story.flights);
  const lat = (bounds[0] + bounds[1]) / 2;
  const lon = (bounds[2] + bounds[3]) / 2;
  const lifted = story.flights.map((flight) => ({
    lat: flight.lat,
    lon: flight.lon,
    up: heights(flight),
  }));
  const highest = lifted.reduce(
    (most, track) => highestOf(track.up, most),
    1e-9,
  );
  const box: Box = [COVER_SIDE, top + 70, W - COVER_SIDE, COVER_LOW];
  const view = (scale: number): CoverView => ({
    lat,
    lon,
    x: 0,
    y: 0,
    scale,
    lift: COVER_LIFT_PX / (highest * scale),
    top,
    lifted,
  });
  /** What the flights and their shadows take up at a scale */
  const span = (scale: number): Box => {
    const at = view(scale);
    const project = coverProjection(at);
    const taken: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const track of lifted) {
      const step = Math.max(1, Math.floor(track.lat.length / COVER_FIXES));
      for (let fix = 0; fix < track.lat.length; fix += step) {
        for (const up of [0, (track.up[fix] ?? 0) * at.lift]) {
          const [x, y] = project(track.lat[fix] ?? 0, track.lon[fix] ?? 0, up);
          taken[0] = Math.min(taken[0], x);
          taken[1] = Math.min(taken[1], y);
          taken[2] = Math.max(taken[2], x);
          taken[3] = Math.max(taken[3], y);
        }
      }
    }
    return taken;
  };
  let fits = 0.001;
  let over = 200;
  for (let round = 0; round < 40; round++) {
    const scale = Math.sqrt(fits * over);
    const taken = span(scale);
    if (
      taken[2] - taken[0] <= box[2] - box[0] &&
      taken[3] - taken[1] <= box[3] - box[1]
    ) {
      fits = scale;
    } else {
      over = scale;
    }
  }
  const taken = span(fits);
  return {
    ...view(fits),
    x: (box[0] + box[2]) / 2 - (taken[0] + taken[2]) / 2,
    y: (box[1] + box[3]) / 2 - (taken[1] + taken[3]) / 2,
  };
}

/** Where the words of a slide end, with its notes in their lines */
function wordsEnd(ctx: Ctx, slide: StorySlide): [number, string[]] {
  const notes = slide.notes.flatMap((note) => wrap(ctx, note, NOTE));
  const last = notes.length ? NOTE_Y + (notes.length - 1) * NOTE_LINE : UNIT_Y;
  return [last + 56, notes];
}

/**
 * The tiles of the ground the cover shows under its words, at the zoom
 * whose pixels are the slide's in the middle of it, or a lower one where
 * that takes more than COVER_TILES. The imagery and the elevation share
 * them. A column may be off the map's east or west end, where the map goes
 * on: the viewer fetches the one it stands for.
 */
export function coverTiles(story: Story): StoryTile[] {
  const slide = story.slides.find(({ id }) => id === "cover");
  const ctx = document.createElement("canvas").getContext("2d");
  if (!slide || !ctx || !story.flights.length) return [];
  return tilesOf(coverView(story, wordsEnd(ctx, slide)[0] + COVER_GAP));
}

function tilesOf({ lat, lon, x, y, scale, top }: CoverView): StoryTile[] {
  const east = Math.cos(lat * DEGREES_TO_RADIANS) * KM_PER_DEGREE * scale;
  const north = KM_PER_DEGREE * scale;
  const sin = Math.sin(COVER_PITCH);
  const cos = Math.cos(COVER_PITCH);
  /** The latitude of the ground at a height of the slide */
  const latitudeAt = (height: number): number => {
    const up = y - height;
    const reach = cos * COVER_EYE - up * sin;
    // At and above the horizon: as far north as the tiles go
    if (reach <= 0) return TILE_LATITUDE;
    return Math.max(
      -TILE_LATITUDE,
      Math.min(TILE_LATITUDE, lat + (up * COVER_EYE) / reach / north),
    );
  };
  // From where the imagery fades in (see imagery) to the foot of the slide
  const from = latitudeAt(top - 40);
  const to = latitudeAt(H);
  const rowOf = (latitude: number, zoom: number): number =>
    Math.floor(
      ((1 - Math.asinh(Math.tan(latitude * DEGREES_TO_RADIANS)) / Math.PI) /
        2) *
        2 ** zoom,
    );
  const columnOf = (longitude: number, zoom: number): number =>
    Math.floor(((longitude + 180) / 360) * 2 ** zoom);
  const metres = TILE_METRES * Math.cos(lat * DEGREES_TO_RADIANS);
  let zoom = Math.max(
    TILE_ZOOMS[0],
    Math.min(TILE_ZOOMS[1], Math.round(Math.log2((metres * scale) / 1000))),
  );
  for (;;) {
    const tiles: StoryTile[] = [];
    for (let row = rowOf(from, zoom); row <= rowOf(to, zoom); row++) {
      // As wide as the view is at the north of the row, where it is widest,
      // and on both sides as wide as on the wider one
      const edge = Math.min(
        from,
        Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** zoom))) /
          DEGREES_TO_RADIANS,
      );
      const away = (edge - lat) * north;
      const half =
        ((W / 2 + Math.abs(x - W / 2)) * (COVER_EYE + away * sin)) /
        COVER_EYE /
        east;
      for (
        let column = columnOf(lon - half, zoom);
        column <= columnOf(lon + half, zoom);
        column++
      ) {
        tiles.push([zoom, column, row]);
      }
    }
    if (tiles.length <= COVER_TILES || zoom <= TILE_ZOOMS[0]) {
      return tiles.slice(0, COVER_TILES);
    }
    zoom--;
  }
}

/** How much the relief is exaggerated, and how strong its light and shade */
const RELIEF_STEEPNESS = 5;
const RELIEF_LIGHT = 0.85;
const RELIEF_SHADE = 0.9;
/** Where the light of the relief comes from: north-west, half way up */
const RELIEF_SUN = [-0.5, 0.5, Math.SQRT1_2] as const;

/** The relief of some tiles as one picture, and the tile at its corner */
interface Relief {
  canvas: HTMLCanvasElement;
  /** Its elevation, a value per pixel; NaN where no tile is */
  metres: Float32Array;
  column: number;
  row: number;
}

/**
 * The relief of `tiles` as light and shade over their ground: white where
 * a slope faces the sun, black where it faces away, clear where it is
 * level, as the sea is. The elevation is Terrarium's, metres in the three
 * colours of a pixel (flown/terrain.py reads the same). Null where none
 * of it has arrived.
 */
export function relief(
  tiles: readonly StoryTile[],
  images: StoryAssets["elevation"],
): Relief | null {
  const have = tiles.filter((tile) => images.has(tileKey(tile)));
  const zoom = have[0]?.[0];
  if (zoom === undefined) return null;
  const columns = have.map(([, column]) => column);
  const rows = have.map(([, , row]) => row);
  const column = Math.min(...columns);
  const row = Math.min(...rows);
  const canvas = document.createElement("canvas");
  const size = ELEVATION_TILE;
  const w = (canvas.width = (Math.max(...columns) - column + 1) * size);
  const h = (canvas.height = (Math.max(...rows) - row + 1) * size);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  for (const tile of have) {
    const image = images.get(tileKey(tile));
    if (image) {
      ctx.drawImage(image, (tile[1] - column) * size, (tile[2] - row) * size);
    }
  }
  const picture = ctx.getImageData(0, 0, w, h);
  const data = picture.data;
  // NaN where no tile is, which leaves its neighbours without a slope
  const metres = new Float32Array(w * h);
  for (let at = 0; at < w * h; at++) {
    metres[at] = data[4 * at + 3]
      ? Math.max(
          0,
          (data[4 * at] ?? 0) * 256 +
            (data[4 * at + 1] ?? 0) +
            (data[4 * at + 2] ?? 0) / 256 -
            32768,
        )
      : NaN;
  }
  const [sunEast, sunNorth, sunUp] = RELIEF_SUN;
  for (let y = 0; y < h; y++) {
    const latitude = Math.atan(
      Math.sinh(Math.PI * (1 - (2 * (row + (y + 0.5) / size)) / 2 ** zoom)),
    );
    const pixel = (TILE_METRES * Math.cos(latitude)) / 2 ** zoom;
    for (let x = 0; x < w; x++) {
      const at = y * w + x;
      const east = (metres[at + 1] ?? NaN) - (metres[at - 1] ?? NaN);
      const north = (metres[at - w] ?? NaN) - (metres[at + w] ?? NaN);
      let light = 0;
      if (x > 0 && x < w - 1 && !Number.isNaN(east + north)) {
        const slopeEast = (RELIEF_STEEPNESS * east) / (2 * pixel);
        const slopeNorth = (RELIEF_STEEPNESS * north) / (2 * pixel);
        light =
          (sunUp - slopeEast * sunEast - slopeNorth * sunNorth) /
            Math.hypot(slopeEast, slopeNorth, 1) -
          sunUp;
      }
      data[4 * at] = data[4 * at + 1] = data[4 * at + 2] = light > 0 ? 255 : 0;
      data[4 * at + 3] =
        255 *
        Math.min(
          1,
          light > 0
            ? (RELIEF_LIGHT * light) / (1 - sunUp)
            : (-RELIEF_SHADE * light) / sunUp,
        );
    }
  }
  ctx.putImageData(picture, 0, 0);
  return { canvas, metres, column, row };
}

/**
 * The imagery of `tiles` as the ground of a slide, below `top`, with their
 * relief over it; false where none of either has arrived. Under a
 * projection that keeps east to the right, as `tilted` does, a row of a
 * tile is a row of the slide, so a tile is drawn in strips, each a
 * rectangle. They go on a canvas of their own first, for the colour that
 * is laid over them. `project` is to count the longitudes on past 180
 * degrees, as the columns of the tiles are.
 */
function imagery(
  ctx: Ctx,
  project: Projection,
  tiles: readonly StoryTile[],
  assets: StoryAssets,
  top: number,
): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const scratch = canvas.getContext("2d");
  if (!scratch) return false;
  scratch.imageSmoothingQuality = "high";
  const shade = relief(tiles, assets.elevation);
  let any = false;
  /** A tile's part of a picture, which begins at (left, upper) in it */
  const lay = (
    [zoom, column, row]: StoryTile,
    image: CanvasImageSource,
    left: number,
    upper: number,
    size: number,
  ): void => {
    any = true;
    const west = (column / 2 ** zoom) * 360 - 180;
    const east = ((column + 1) / 2 ** zoom) * 360 - 180;
    const latitudeOf = (y: number): number =>
      Math.atan(Math.sinh(Math.PI * (1 - (2 * (row + y / size)) / 2 ** zoom))) /
      DEGREES_TO_RADIANS;
    for (let y = 0; y < size; y += TILE_STRIP) {
      const north = latitudeOf(y);
      const south = latitudeOf(y + TILE_STRIP);
      const [, y0] = project(north, west);
      const [, y1] = project(south, west);
      const [x0] = project((north + south) / 2, west);
      const [x1] = project((north + south) / 2, east);
      // From one whole pixel to another, the next one's first: with a gap
      // or an overlap the relief, which is seen through, showed every seam
      const [left0, right0] = [Math.round(x0), Math.round(x1)];
      const [upper0, lower0] = [Math.round(y0), Math.round(y1)];
      scratch.drawImage(
        image,
        left,
        upper + y,
        size,
        TILE_STRIP,
        left0,
        upper0,
        right0 - left0,
        lower0 - upper0,
      );
    }
  };
  for (const tile of tiles) {
    const image = assets.tiles.get(tileKey(tile));
    if (image) lay(tile, image, 0, 0, image.height);
  }
  if (shade) {
    const size = ELEVATION_TILE;
    for (const tile of tiles) {
      if (assets.elevation.has(tileKey(tile))) {
        lay(
          tile,
          shade.canvas,
          (tile[1] - shade.column) * size,
          (tile[2] - shade.row) * size,
          size,
        );
      }
    }
  }
  if (!any) return false;
  // The hue of the navy over it: fields and snow are then of the map's
  // colours, and the heat reads on them as it does on the map
  scratch.globalCompositeOperation = "color";
  scratch.fillStyle = "rgba(24,52,92,.55)";
  scratch.fillRect(0, 0, W, H);
  // None of it under the words
  scratch.globalCompositeOperation = "destination-in";
  // Nor an edge where Mercator's tiles end, which a map of half the world
  // is small enough to show
  const [first, last] = [tiles[0], tiles.at(-1)];
  const ends = [first?.[2] ?? 0, (last?.[2] ?? 0) + 1].map((row) => {
    const part = Math.PI * (1 - (2 * row) / 2 ** (first?.[0] ?? 0));
    return project(Math.atan(Math.sinh(part)) / DEGREES_TO_RADIANS, 0)[1];
  });
  const upper = Math.max(top, ends[0]!);
  // A world whole in the picture is a band, which keeps its middle
  const soft = Math.min(220, (ends[1]! - upper) / 4);
  for (const [from, to] of [
    [upper, upper + soft],
    [ends[1]!, ends[1]! - soft],
  ] as const) {
    if (to < from && from >= H) continue;
    const mask = scratch.createLinearGradient(0, from, 0, to);
    mask.addColorStop(0, "rgba(0,0,0,0)");
    mask.addColorStop(1, "#000");
    scratch.fillStyle = mask;
    scratch.fillRect(0, 0, W, H);
  }
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
  letGo(canvas);
  if (shade) letGo(shade.canvas);
  return true;
}

/** A flag on its pin: four to three, as the site has them */
const PIN_FLAG = [64, 48] as const;
/** How long the stem of a pin may be, and how far its flag may lean aside */
const PIN_STEMS = [62, 104, 146, 188];
const PIN_LEANS = [0, 44, -44];

/** A country's flag over one of its airports */
interface Pin {
  country: string;
  /** The airport, and the foot of the flag over it */
  at: readonly [number, number];
  top: readonly [number, number];
}

const pinBox = ([x, y]: readonly [number, number]): Box => [
  x - PIN_FLAG[0] / 2 - 5,
  y - PIN_FLAG[1] - 5,
  x + PIN_FLAG[0] / 2 + 5,
  y + 5,
];

/**
 * A pin for every country that has a flag, at the airport of it that is
 * furthest from the home base, and the home's country at the home base. A
 * stem is as short as keeps its flag clear of the others, of the box with
 * the home base's code and of the slide's edges, and leans aside before it
 * gets longer.
 */
function flagPins(
  ctx: Ctx,
  story: Story,
  flags: StoryFlags,
  project: Projection,
  top: number,
): Pin[] {
  const { home, origin } = story;
  const pins: Pin[] = [];
  const boxes: Box[] = [];
  if (home) {
    boxes.push(homeChipBox(ctx, codeOf(home), project(home.lat, home.lon)));
  }
  for (const country of story.countries) {
    if (!flags.has(country)) continue;
    const there = story.airports.filter(
      (airport) => airport.country === country,
    );
    const far = (airport: Airport): number =>
      origin ? calculateDistance(origin, [airport.lat, airport.lon]) : 0;
    const airport =
      home?.country === country
        ? home
        : there.reduce<Airport | undefined>(
            (best, next) => (best && far(best) >= far(next) ? best : next),
            undefined,
          );
    if (!airport) continue;
    const at = project(airport.lat, airport.lon);
    const tops = PIN_STEMS.flatMap((stem) =>
      PIN_LEANS.map((lean): [number, number] => [at[0] + lean, at[1] - stem]),
    );
    const free = (candidate: readonly [number, number]): boolean => {
      const box = pinBox(candidate);
      return (
        box[0] >= 24 &&
        box[2] <= W - 24 &&
        box[1] >= top &&
        boxes.every((other) => apart(box, other, 0, 0))
      );
    };
    const chosen = tops.find(free) ?? tops[0] ?? at;
    boxes.push(pinBox(chosen));
    pins.push({ country, at, top: chosen });
  }
  return pins;
}

/** The pins, those further back first: a stem, a white frame and the flag */
function drawPins(ctx: Ctx, flags: StoryFlags, pins: readonly Pin[]): void {
  const [width, height] = PIN_FLAG;
  for (const { country, at, top } of [...pins].sort(
    (a, b) => a.at[1] - b.at[1],
  )) {
    const image = flags.get(country);
    if (!image) continue;
    const left = top[0] - width / 2;
    const upper = top[1] - height;
    ctx.save();
    ctx.lineCap = "round";
    for (const [color, stroke] of [
      ["rgba(11,17,26,.75)", 7],
      ["#fff", 3],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = stroke;
      ctx.beginPath();
      ctx.moveTo(at[0], at[1]);
      ctx.lineTo(top[0], top[1]);
      ctx.stroke();
    }
    ctx.shadowColor = "rgba(0,0,0,.65)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.beginPath();
    ctx.roundRect(left - 3, upper - 3, width + 6, height + 6, 10);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(left, upper, width, height, 7);
    ctx.clip();
    ctx.drawImage(image, left, upper, width, height);
    // Light from above, as on anything that stands up
    const gloss = ctx.createLinearGradient(0, upper, 0, top[1]);
    gloss.addColorStop(0, "rgba(255,255,255,.22)");
    gloss.addColorStop(0.5, "rgba(255,255,255,0)");
    gloss.addColorStop(1, "rgba(0,0,0,.18)");
    ctx.fillStyle = gloss;
    ctx.fillRect(left, upper, width, height);
    ctx.restore();
  }
}

/** Pixels to a kilometre at the home base: a circuit fills the slide */
const CIRCUIT_SCALE = 118;
/** A circuit is flown some 300 m up, which is drawn this many times as high */
const CIRCUIT_LIFT = 3.4;
/** How far from the home base a fix still belongs to its circuits, in km */
const CIRCUIT_REACH_KM = 13;
/** A circuit's heights are evened out over this many fixes on either side */
const CIRCUIT_SMOOTH = 3;
/**
 * How far the lowest fix of a flight near the home base may be from the
 * others' and still be taken for the ground there, in feet: altimeters
 * differ by less from day to day
 */
const FIELD_LEEWAY_FT = 300;
/** A visit that stays this many feet over the ground only passes by */
const PASSING_FT = 1500;
/** How short and how long the two legs at a tooth are, in kilometres */
const TOOTH_LEG_KM = [0.1, 1] as const;
/** The cosine of the turn from which a fix is a tooth: 120° */
const TOOTH_TURN = -0.5;

/**
 * `track` without its teeth: the fixes it jumps to and straight back from,
 * which a recorder writes when it loses its place for a moment. From as
 * near as the circuits are seen, one is a bolt across the picture. No
 * aircraft turns back on itself within a kilometre between two fixes, so
 * where a track does, the fix is not where it was.
 */
function withoutTeeth(track: Lifted): Lifted {
  const kept = track.lat.map((_, index) => index);
  const [short, long] = TOOTH_LEG_KM;
  /** From one kept fix to the next: east and north in km, and how far */
  const leg = (from: number, to: number): [number, number, number] => {
    const a = kept[from] ?? 0;
    const b = kept[to] ?? 0;
    const lat = track.lat[b] ?? 0;
    const east =
      ((track.lon[b] ?? 0) - (track.lon[a] ?? 0)) *
      KM_PER_DEGREE *
      Math.cos(lat * DEGREES_TO_RADIANS);
    const north = (lat - (track.lat[a] ?? 0)) * KM_PER_DEGREE;
    return [east, north, Math.hypot(east, north)];
  };
  for (let at = 1; at < kept.length - 1;) {
    const [e0, n0, l0] = leg(at - 1, at);
    const [e1, n1, l1] = leg(at, at + 1);
    if (
      l0 >= short &&
      l0 <= long &&
      l1 >= short &&
      l1 <= long &&
      (e0 * e1 + n0 * n1) / (l0 * l1) < TOOTH_TURN
    ) {
      kept.splice(at, 1);
      // The fix before may be one now that its neighbour is another
      at = Math.max(1, at - 1);
    } else {
      at++;
    }
  }
  const pick = (values: readonly number[]): number[] =>
    kept.map((index) => values[index] ?? 0);
  return { lat: pick(track.lat), lon: pick(track.lon), up: pick(track.up) };
}

/**
 * `track` with its corners cut, twice: between two fixes five seconds
 * apart a turn is a corner, and from as near as the circuits are seen it
 * shows as one. The line stays within a quarter of a leg of the fixes.
 */
function rounded(track: Lifted): Lifted {
  const cut = (values: readonly number[]): number[] => {
    const first = values[0];
    const last = values.at(-1);
    if (first === undefined || last === undefined) return [];
    const out = [first];
    for (let index = 1; index < values.length; index++) {
      const a = values[index - 1] ?? 0;
      const b = values[index] ?? 0;
      out.push(0.75 * a + 0.25 * b, 0.25 * a + 0.75 * b);
    }
    out.push(last);
    return out;
  };
  const twice = (values: readonly number[]): number[] => cut(cut(values));
  return {
    lat: twice(track.lat),
    lon: twice(track.lon),
    up: twice(track.up),
  };
}

/** The artwork of each slide; `top` is where the words end */
const ART: Record<
  SlideId,
  (
    ctx: Ctx,
    story: Story,
    slide: StorySlide,
    top: number,
    assets: StoryAssets,
  ) => Steps
> = {
  /**
   * Every flight in full from the side, each as high as it was flown with
   * its shadow under it, on the ground as a satellite sees it. The
   * airports have their codes, and every country its flag on a pin.
   */
  *cover(ctx, story, _slide, top, assets) {
    const view = coverView(story, top + COVER_GAP);
    const project = coverProjection(view);
    const lit = imagery(
      ctx,
      coverProjection(view, (degrees) => degrees),
      tilesOf(view),
      assets,
      view.top - 40,
    );
    ground(ctx, view.lifted, project, view.lift, "rgba(60,170,255,.06)");
    if (lit) {
      // Darker towards the sides, which keeps the eye on the flights
      for (const [from, to] of [
        [0, 170],
        [W, W - 170],
      ] as const) {
        const side = ctx.createLinearGradient(from, 0, to, 0);
        side.addColorStop(0, "rgba(7,11,17,.55)");
        side.addColorStop(1, "rgba(7,11,17,0)");
        ctx.fillStyle = side;
        ctx.fillRect(Math.min(from, to), view.top - 40, 170, H);
      }
    }
    yield* heat(
      ctx,
      (scratch) => {
        for (const track of view.lifted) {
          trace3(scratch, track, project, view.lift);
        }
      },
      1.1,
      1.3,
    );
    clearWords(ctx, view.top - 30);
    const pins = flagPins(ctx, story, assets.flags, project, view.top + 20);
    // The codes keep off the flags and their stems
    airportCodes(
      ctx,
      story,
      project,
      view.top + 20,
      1800,
      [
        ...pins.map(({ top: foot }) => pinBox(foot)),
        ...pins.map(({ at, top: foot }): Box => [
          Math.min(at[0], foot[0]) - 7,
          foot[1],
          Math.max(at[0], foot[0]) + 7,
          at[1] - 12,
        ]),
      ],
      pins.map(({ at }) => at),
    );
    drawPins(ctx, assets.flags, pins);
    if (lit) {
      // The licences of what the ground is made of ask for their credit
      // wherever it goes
      const credit = [
        ...(assets.tiles.size ? IMAGERY_CREDIT : []),
        ...(assets.elevation.size ? [RELIEF_CREDIT] : []),
      ];
      credit.forEach((line, index) =>
        put(
          ctx,
          line,
          M,
          1876 - (credit.length - 1 - index) * 30,
          CREDIT,
          MUTED,
          "left",
          true,
        ),
      );
    }
  },

  /** The distance as one arc over the globe, from where the flights start */
  *distance(ctx, story, slide, top) {
    const [lat, lon] = story.origin ?? [0, 0];
    // Down to the caption, or past its row where the slide has none
    const low = slide.caption ? ROW - 70 : ROW + 30;
    const radius = Math.min(440, (low - top) / 2 - 10);
    const cx = W / 2;
    const cy = (top + low) / 2;
    const start = toVector(lat, lon);
    const angle = story.km / EARTH_RADIUS_KM;
    // Towards the city the distance reaches, or due east
    const towards = story.city
      ? toVector(...story.city.at)
      : along(
          start,
          [
            -Math.sin(lon * DEGREES_TO_RADIANS),
            Math.cos(lon * DEGREES_TO_RADIANS),
            0,
          ],
          1,
        );
    const cos = dotProduct(start, towards);
    const off: Vector = [
      towards[0] - start[0] * cos,
      towards[1] - start[1] * cos,
      towards[2] - start[2] * cos,
    ];
    const length = Math.hypot(...off) || 1;
    const heading: Vector = [off[0] / length, off[1] / length, off[2] / length];
    const on = (t: number): Vector => along(start, heading, t);
    // Seen from over the middle of the arc, a little to its northern side
    let normal: Vector = [
      start[1] * heading[2] - start[2] * heading[1],
      start[2] * heading[0] - start[0] * heading[2],
      start[0] * heading[1] - start[1] * heading[0],
    ];
    if (normal[2] < 0) normal = [-normal[0], -normal[1], -normal[2]];
    const eye = along(on(Math.min(angle, Math.PI) / 2), normal, GLOBE_TILT);
    const eyeLat = Math.asin(eye[2]);
    const eyeLon = Math.atan2(eye[1], eye[0]);
    const right: Vector = [-Math.sin(eyeLon), Math.cos(eyeLon), 0];
    const up: Vector = [
      -Math.sin(eyeLat) * Math.cos(eyeLon),
      -Math.sin(eyeLat) * Math.sin(eyeLon),
      Math.cos(eyeLat),
    ];
    /** Where a point of the globe is on the slide, and whether it faces it */
    const project = (v: Vector): [number, number, number] => [
      cx + radius * dotProduct(v, right),
      cy - radius * dotProduct(v, up),
      dotProduct(v, eye),
    ];
    /** A line over the globe, the part of it that faces the slide */
    const line = (
      target: Ctx,
      steps: number,
      at: (step: number) => Vector,
    ): void => {
      let drawing = false;
      target.beginPath();
      for (let step = 0; step <= steps; step++) {
        const [x, y, facing] = project(at(step));
        // Behind the globe, unless it is high enough to show past its edge
        if (facing <= 0 && Math.hypot(x - cx, y - cy) <= radius)
          drawing = false;
        else if (drawing) target.lineTo(x, y);
        else {
          target.moveTo(x, y);
          drawing = true;
        }
      }
      target.stroke();
    };

    const glow = ctx.createRadialGradient(
      cx,
      cy,
      radius * 0.9,
      cx,
      cy,
      radius * 1.16,
    );
    glow.addColorStop(0, "rgba(60,195,255,0)");
    glow.addColorStop(0.45, "rgba(60,195,255,.34)");
    glow.addColorStop(1, "rgba(30,105,230,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, cy - radius * 1.2, W, radius * 2.4);
    const body = ctx.createRadialGradient(
      cx - radius * 0.3,
      cy - radius * 0.35,
      radius * 0.1,
      cx,
      cy,
      radius,
    );
    body.addColorStop(0, "#16243a");
    body.addColorStop(1, "#0a1019");
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.strokeStyle = "rgba(38,59,87,.6)";
    ctx.lineWidth = 1.5;
    for (let meridian = -180; meridian < 180; meridian += 20) {
      line(ctx, 60, (step) => toVector(step * 3 - 90, meridian));
    }
    for (let parallel = -80; parallel <= 80; parallel += 20) {
      line(ctx, 120, (step) => toVector(parallel, step * 3));
    }
    // The land in dots: a row every two degrees, and as many in a row as
    // its latitude is long, so that they are as close at the poles
    for (let row = -87; row < 90; row += 2) {
      const dots = Math.max(
        1,
        Math.round(180 * Math.cos(row * DEGREES_TO_RADIANS)),
      );
      for (let index = 0; index < dots; index++) {
        const column = -180 + ((index + 0.5) * 360) / dots;
        if (!isLand(row, column)) continue;
        const [x, y, facing] = project(toVector(row, column));
        if (facing < 0.05) continue;
        ctx.beginPath();
        ctx.arc(x, y, radius * 0.0074 * (0.45 + 0.55 * facing), 0, 2 * Math.PI);
        ctx.fillStyle = `rgba(140,200,255,${0.3 + 0.6 * facing})`;
        ctx.fill();
      }
    }
    ctx.strokeStyle = "rgba(120,225,255,.7)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
    ctx.stroke();

    // A ball and not a disc: the night on the side away from the light
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
    ctx.clip();
    const night = ctx.createRadialGradient(
      cx + radius * 0.55,
      cy + radius * 0.6,
      radius * 0.2,
      cx + radius * 0.2,
      cy + radius * 0.25,
      radius * 1.25,
    );
    night.addColorStop(0, "rgba(3,6,10,.6)");
    night.addColorStop(0.6, "rgba(3,6,10,.16)");
    night.addColorStop(1, "rgba(3,6,10,0)");
    ctx.fillStyle = night;
    ctx.fillRect(cx - radius, cy - radius, 2 * radius, 2 * radius);
    const day = ctx.createRadialGradient(
      cx - radius * 0.45,
      cy - radius * 0.5,
      0,
      cx - radius * 0.45,
      cy - radius * 0.5,
      radius * 0.9,
    );
    day.addColorStop(0, "rgba(120,200,255,.2)");
    day.addColorStop(1, "rgba(120,200,255,0)");
    ctx.fillStyle = day;
    ctx.fillRect(cx - radius, cy - radius, 2 * radius, 2 * radius);
    ctx.restore();
    // The line flies over the globe, highest half way, and its shadow
    // stays on the ground
    const shadow = (step: number): Vector => on((angle * step) / 240);
    const flown = (step: number): Vector => {
      const [vx, vy, vz] = shadow(step);
      const lift = 1 + GLOBE_LIFT * Math.sin((Math.PI * step) / 240);
      return [vx * lift, vy * lift, vz * lift];
    };
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(4,8,14,.55)";
    ctx.lineWidth = 10;
    line(ctx, 240, shadow);
    ctx.strokeStyle = "rgba(60,150,255,.25)";
    ctx.lineWidth = 2;
    line(ctx, 240, shadow);
    yield* heat(ctx, (scratch) => line(scratch, 240, flown), 0.85, 5);
    const [startX, startY] = project(start);
    dot(ctx, startX, startY, 13);
    if (story.home) {
      chip(ctx, placeOf(story.home), startX, startY - 58, "home", CITY);
    }
    const [endX, endY, facing] = project(on(angle));
    if (facing > 0) {
      dot(ctx, endX, endY, 13);
      if (story.city) {
        chip(ctx, story.city.name, endX, endY + 62, "noted", CITY);
      }
    }
  },

  /**
   * The airports by name on the map of the flights between them, as large
   * as the slide takes: the flights run off its edges, the names do not
   */
  *destinations(ctx, story, _slide, top) {
    const low = 1740;
    const bounds = boundsOf(
      [
        {
          lat: story.airports.map((airport) => airport.lat),
          lon: story.airports.map((airport) => airport.lon),
        },
      ],
      story.flights,
    );
    const project = fitted(
      bounds,
      W / 2,
      (top + 44 + low) / 2,
      W - 120,
      low - top - 44,
    );
    yield* heat(ctx, tracks(story.flights, project), 1.25, 1);
    airportNames(ctx, story, project, top - 16, ROW + 14);
  },

  /** The highest flight, over the ground it crossed where the build knows it */
  *climb(ctx, story, _slide, top) {
    const flight = story.highest;
    if (!flight) return;
    // Which flight the chart is of, over it
    put(ctx, "THE HIGHEST FLIGHT", M, top + 30, TITLE, BLUE);
    const base = ROW - 64;
    const peak = top + 142;
    const km = distances(flight);
    const total = km.at(-1) || 1;
    const ceiling = highestOf(flight.alt, Math.max(1, story.maxAltitudeFt));
    const x = (index: number): number =>
      M + ((W - 2 * M) * (km[index] ?? 0)) / total;
    const y = (feet: number): number =>
      base - ((base - peak) * Math.max(0, feet)) / ceiling;
    const path = (target: Ctx, feet: readonly number[]): void => {
      target.beginPath();
      feet.forEach((value, index) =>
        index
          ? target.lineTo(x(index), y(value))
          : target.moveTo(x(index), y(value)),
      );
    };
    const under = (feet: readonly number[], from: string, to: string): void => {
      path(ctx, feet);
      ctx.lineTo(W - M, base);
      ctx.lineTo(M, base);
      const gradient = ctx.createLinearGradient(0, peak, 0, base);
      gradient.addColorStop(0, from);
      gradient.addColorStop(1, to);
      ctx.fillStyle = gradient;
      ctx.fill();
    };
    // A line every few thousand feet, two to four of them
    const grid =
      [500, 1000, 2000, 2500, 5000, 10000].find(
        (step) => ceiling / step <= 4.2,
      ) ?? 20000;
    const levels: number[] = [];
    for (let feet = grid; feet < ceiling * 0.97; feet += grid) {
      levels.push(feet);
    }
    ctx.fillStyle = "rgba(84,112,143,.22)";
    for (const feet of levels) ctx.fillRect(M, y(feet), W - 2 * M, 2);
    under(flight.alt, "rgba(60,195,255,.2)", "rgba(30,105,230,.02)");
    const ground = flight.ground;
    if (ground) {
      // Evened out along the way: a fix every few hundred metres takes
      // every rock of the model along, and the chart is of the flight
      const reach = total * TERRAIN_SMOOTH;
      let from = 0;
      let to = 0;
      let sum = 0;
      const smooth = ground.map((_, index) => {
        const at = km[index] ?? 0;
        while (to < ground.length && (km[to] ?? 0) <= at + reach) {
          sum += ground[to++] ?? 0;
        }
        while ((km[from] ?? 0) < at - reach) sum -= ground[from++] ?? 0;
        return sum / (to - from);
      });
      under(smooth, "#3a5478", "#101925");
      path(ctx, smooth);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#7f9fc6";
      ctx.lineWidth = 3;
      ctx.stroke();
      // Named at its summit, where the flight leaves it the room
      const summit = smooth.indexOf(highestOf(smooth));
      const summitY = y(smooth[summit] ?? 0);
      if (y(flight.alt[summit] ?? 0) < summitY - 90) {
        put(
          ctx,
          "terrain",
          Math.min(W - M - 60, Math.max(M + 60, x(summit))),
          summitY - 20,
          CHART,
          MUTED,
          "center",
        );
      }
    }
    yield* heat(
      ctx,
      (scratch) => {
        path(scratch, flight.alt);
        scratch.stroke();
      },
      0.8,
      5,
    );
    for (const feet of levels) {
      const line = y(feet);
      // Not where the flight goes through the words
      const crossed = flight.alt.some(
        (value, index) =>
          x(index) > W - M - 170 &&
          y(value) > line - 70 &&
          y(value) < line + 24,
      );
      if (!crossed) {
        put(
          ctx,
          formatNumber(feet) + " ft",
          W - M,
          line - 12,
          CHART,
          MUTED,
          "right",
        );
      }
    }
    const highest = flight.alt.indexOf(highestOf(flight.alt));
    dot(ctx, x(highest), y(flight.alt[highest] ?? 0), 9);
    put(
      ctx,
      formatNumber(story.maxAltitudeFt) + " ft",
      Math.min(W - M - 90, Math.max(M + 90, x(highest))),
      peak - 28,
      STRONG,
      TEXT,
      "center",
    );
    axis(ctx, base + 14);
    const codeAt = (name: string | undefined): string => {
      const airport = story.airports.find((entry) => entry.name === name);
      return airport ? codeOf(airport) : "";
    };
    const from = codeAt(flight.info.start_airport);
    const to = codeAt(flight.info.end_airport);
    // An airport without a code has its name there, which may be long
    const [fromType, toType] = [from, to].map((end) =>
      inColumn(ctx, end || " ", { ...CODE, size: 34 }, 0.4 * (W - 2 * M)),
    ) as [Type, Type];
    const clear = (end: string, type: Type): number =>
      Math.max(170, widthOf(ctx, end, type) + 80);
    if (from) put(ctx, from, M, ROW, fromType, TEXT);
    else put(ctx, "Take-off", M, ROW, SMALL, MUTED);
    if (to) put(ctx, to, W - M, ROW, toType, TEXT, "right");
    else put(ctx, "Landing", W - M, ROW, SMALL, MUTED, "right");
    const nm = total / NAUTICAL_MILES_TO_KM;
    const step = axisStep(nm);
    for (let mark = step; mark < nm; mark += step) {
      const at = M + ((W - 2 * M) * mark) / nm;
      // Clear of the names at the two ends
      if (at > M + clear(from, fromType) && at < W - M - clear(to, toType)) {
        put(ctx, formatNumber(mark) + " nm", at, ROW, SMALL, MUTED, "center");
      }
    }
  },

  /**
   * The circuits at the home base from the side, as high as they were
   * flown over a ground of squares a kilometre wide
   */
  *landings(ctx, story) {
    const [lat, lon] = story.origin ?? [0, 0];
    const project = tilted(
      lat,
      lon,
      W / 2,
      HUB_Y + 90,
      CIRCUIT_SCALE,
      CIRCUIT_PITCH,
    );
    const reachLat = CIRCUIT_REACH_KM / KM_PER_DEGREE;
    const reachLon = reachLat / Math.cos(lat * DEGREES_TO_RADIANS);
    // What each flight flew near the home base, a track for every visit,
    // in feet for now
    const visits: Lifted[][] = [];
    for (const flight of story.flights) {
      const runs: Lifted[] = [];
      let run: Lifted | null = null;
      flight.lat.forEach((la, index) => {
        const lo = flight.lon[index] ?? 0;
        if (
          Math.abs(la - lat) > reachLat ||
          Math.abs(turned(lo - lon)) > reachLon
        ) {
          run = null;
          return;
        }
        if (!run) runs.push((run = { lat: [], lon: [], up: [] }));
        run.lat.push(la);
        run.lon.push(lo);
        run.up.push(flight.alt[index] ?? 0);
      });
      if (runs.length) visits.push(runs);
    }
    // The ground is where a flight was lowest there, by its own altimeter:
    // not where it was lowest anywhere, which is another field's height.
    // One that only passed overhead, or whose recorder dropped out, stands
    // on the ground of the others instead.
    const lows = visits.map((runs) =>
      runs.reduce((low, run) => Math.min(low, lowestOf(run.up)), Infinity),
    );
    const field = [...lows].sort((a, b) => a - b)[lows.length >> 1] ?? 0;
    const runs = visits.flatMap((ofFlight, index) => {
      const low = lows[index] ?? field;
      const ground = Math.abs(low - field) > FIELD_LEEWAY_FT ? field : low;
      return (
        ofFlight
          // What passed high overhead is no circuit, and would cross the
          // words of the slide
          .filter((run) => lowestOf(run.up) - ground < PASSING_FT)
          .map((run) => ({
            ...run,
            up: run.up.map(
              (feet) => (Math.max(0, feet - ground) * FEET_TO_METERS) / 1000,
            ),
          }))
      );
    });
    // A recorder's altitude comes in steps, which a line seen from the
    // side shows as teeth, as it does a fix that is out of place and the
    // corner at every fix of a turn
    const lifted = runs.map((run) => {
      const track = withoutTeeth(run);
      const up = track.up.map((_, index) => {
        const near = track.up.slice(
          Math.max(0, index - CIRCUIT_SMOOTH),
          index + CIRCUIT_SMOOTH + 1,
        );
        return near.reduce((sum, value) => sum + value, 0) / near.length;
      });
      return rounded({ ...track, up });
    });
    ctx.strokeStyle = "rgba(84,112,143,.16)";
    ctx.lineWidth = 1.5;
    const km = 1 / KM_PER_DEGREE;
    const kmLon = km / Math.cos(lat * DEGREES_TO_RADIANS);
    for (let k = -12; k <= 12; k++) {
      ctx.beginPath();
      ctx.moveTo(...project(lat - 12 * km, lon + k * kmLon));
      ctx.lineTo(...project(lat + 12 * km, lon + k * kmLon));
      ctx.moveTo(...project(lat + k * km, lon - 12 * kmLon));
      ctx.lineTo(...project(lat + k * km, lon + 12 * kmLon));
      ctx.stroke();
    }
    ground(
      ctx,
      lifted,
      project,
      CIRCUIT_LIFT,
      "rgba(60,170,255,.05)",
      Infinity,
    );
    yield* heat(
      ctx,
      (scratch) => {
        for (const track of lifted)
          trace3(scratch, track, project, CIRCUIT_LIFT);
      },
      0.8,
      // The few circuits of a year of journeys are to show as well as the
      // many of a year of training
      Math.max(0.4, Math.min(1.3, 0.5 * Math.sqrt(90 / lifted.length))),
    );
    clearWords(ctx, NOTE_Y + 70);
    fade(ctx, ROW - 200, ROW - 50, 0, 0.8);
    ctx.fillStyle = "rgba(11,17,26,.8)";
    ctx.fillRect(0, ROW - 50, W, H - ROW + 50);
  },
};

/**
 * Draw `slide` of `story` on a canvas of its own, a step at a time: with
 * hundreds of flights a slide takes seconds on a phone, and the page can
 * answer in between. Null where the browser gives the page no canvas to
 * draw on.
 */
export function* slideSteps(
  story: Story,
  slide: StorySlide,
  assets: StoryAssets = {
    flags: new Map(),
    tiles: new Map(),
    elevation: new Map(),
  },
): Generator<void, HTMLCanvasElement | null> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, H);
  // A little light behind the artwork, so the ground is not one flat colour
  const depth = ctx.createRadialGradient(
    W / 2,
    HUB_Y - 20,
    80,
    W / 2,
    HUB_Y - 20,
    1050,
  );
  depth.addColorStop(0, "#122035");
  depth.addColorStop(0.55, NAVY);
  depth.addColorStop(1, "#070b11");
  ctx.fillStyle = depth;
  ctx.fillRect(0, 0, W, H);
  // The artwork starts where the words end, and they are drawn over it:
  // some of it fills the slide
  const [top, notes] = wordsEnd(ctx, slide);
  let done = false;
  try {
    yield* ART[slide.id](ctx, story, slide, top, assets);
    done = true;
  } finally {
    // Closed halfway: nobody gets the canvas to let go of it
    if (!done) letGo(canvas);
  }
  words(ctx, slide, notes);
  caption(ctx, slide.caption);
  return canvas;
}

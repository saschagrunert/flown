/**
 * The names of the destinations over a film: each comes in as the first
 * flight lands there and goes with its place as the camera moves. Which
 * side of its place it keeps is settled before the film begins, for all of
 * it, so no name ever jumps.
 */
import {
  ease,
  FILM_HEIGHT,
  FILM_WIDTH,
  filmCamera,
  onFilm,
  type FilmCamera,
  type FilmShot,
} from "../calculations/filmShot";
import { countryDisplayName } from "../utils/formatters";
import type { FilmWords } from "./filmRenderer";
import { BLUE, NAVY, put, TEXT, widthOf } from "./storyArt";

/** A place to name, on the plane of the film */
export interface FilmPlace {
  name: string;
  /** Its country, where the name is to say it */
  country?: string;
  x: number;
  y: number;
  /** Kilometres above the sea, as the ground lies there */
  up: number;
  /** The second of the film a flight first lands there */
  from: number;
  home: boolean;
}

/** A name drawn once, and where it is shown */
interface Label extends FilmPlace {
  picture: HTMLCanvasElement;
  width: number;
  height: number;
  /** From its place to its middle; null for one there was no room for */
  offset: Offset | null;
}
type Offset = readonly [x: number, y: number, reach: number];
type Box = [left: number, top: number, right: number, bottom: number];
type Spot = readonly [number, number] | null;

const NAME = { weight: 600, size: 33 };
const COUNTRY = { weight: 650, size: 22, spacing: 2.2 };
const LINE = 38;
/** A name wider than this goes on two lines if it can */
const WIDE = 250;
const FLAG = [32, 24] as const;
/** The names are drawn at twice their size, for as they grow in */
const SHARP = 2;

/** A name in the lines it reads best in: one, or two of the same length */
function linesOf(ctx: CanvasRenderingContext2D, name: string): string[] {
  let best = [name];
  let width = widthOf(ctx, name, NAME);
  if (width <= WIDE) return best;
  for (const { index } of name.matchAll(/[ /-]/g)) {
    const pair = [name.slice(0, index + 1).trim(), name.slice(index + 1)];
    const widest = Math.max(...pair.map((line) => widthOf(ctx, line, NAME)));
    if (widest < width) {
      width = widest;
      best = pair;
    }
  }
  return best;
}

/** The picture of a name: on the page's blue for the home base */
function labelOf(
  place: FilmPlace,
  flags: ReadonlyMap<string, CanvasImageSource>,
): Label | null {
  const picture = document.createElement("canvas");
  const ctx = picture.getContext("2d");
  if (!ctx) return null;
  const { home } = place;
  const lines = linesOf(ctx, place.name);
  const country = place.country
    ? countryDisplayName(place.country).toUpperCase()
    : "";
  const flag = place.country ? flags.get(place.country) : undefined;
  const indent = flag ? FLAG[0] + 10 : 0;
  const countryWidth = country ? widthOf(ctx, country, COUNTRY) + indent : 0;
  const [aside, above] = home ? [20, 11] : [9, 6];
  const width = Math.ceil(
    Math.max(countryWidth, ...lines.map((line) => widthOf(ctx, line, NAME))) +
      2 * aside,
  );
  const height = lines.length * LINE + (country ? 34 : 0) + 2 * above;
  picture.width = width * SHARP;
  picture.height = height * SHARP;
  ctx.scale(SHARP, SHARP);
  if (home) {
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, 12);
    ctx.fillStyle = BLUE;
    ctx.fill();
  }
  lines.forEach((line, index) =>
    put(
      ctx,
      line,
      width / 2,
      above + 30 + index * LINE,
      NAME,
      home ? NAVY : TEXT,
      "center",
      !home,
    ),
  );
  if (country) {
    const x = (width - countryWidth) / 2;
    const y = above + lines.length * LINE + 4;
    if (flag) drawFlag(ctx, flag, x, y, ...FLAG);
    put(
      ctx,
      country,
      x + indent,
      y + 20,
      COUNTRY,
      home ? "#1d3a57" : BLUE,
      "left",
      !home,
    );
  }
  return { ...place, picture, width, height, offset: null };
}

/** A flag with round corners and a rim, which a white one needs */
export function drawFlag(
  ctx: CanvasRenderingContext2D,
  flag: CanvasImageSource,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, height / 7);
  ctx.save();
  ctx.clip();
  ctx.drawImage(flag, x, y, width, height);
  ctx.restore();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255,255,255,.32)";
  ctx.stroke();
  ctx.restore();
}

/** How far from its place a name may stand, and in how many directions */
const RINGS = [22, 44, 72, 104, 140, 180, 226, 276];
const TURNS = 24;
/** Kept free around a place, and around a name */
const PLACE_GAP = 13;
const NAME_GAP = 3;
/** The edge of the picture a name keeps from */
const EDGE = 26;
/** In the last picture the names are below its words and above its credit */
const LAST_TOP = 890;
const LAST_BOTTOM = 1790;
/** What it costs a name to hide something at one moment, or in the end */
const PASSING = 8;
const LASTING = 60;
/** A name that costs more than this is left out */
const TOO_MUCH = 90;

const boxOf = (
  [x, y]: readonly [number, number],
  { width, height }: Label,
  [dx, dy]: Offset,
): Box => [
  x + dx - width / 2,
  y + dy - height / 2,
  x + dx + width / 2,
  y + dy + height / 2,
];
const overlap = (a: Box, b: Box, gap: number): boolean =>
  a[0] < b[2] + gap &&
  b[0] < a[2] + gap &&
  a[1] < b[3] + gap &&
  b[1] < a[3] + gap;

/**
 * Settle the offset of every label: apart from the other names and their
 * places at every moment they are shown together, above all in the last
 * picture, and as near its own place as that allows. The order they are
 * settled in decides who gets the room, so a few are tried.
 */
function settle(
  labels: Label[],
  moments: readonly { t: number; spots: Spot[] }[],
): void {
  const end = moments.length - 1;
  const lay = (
    order: readonly number[],
  ): { offsets: (Offset | null)[]; cost: number } => {
    const offsets: (Offset | null)[] = labels.map(() => null);
    let total = 0;
    for (const index of order) {
      const label = labels[index]!;
      let best: Offset | null = null;
      let least = TOO_MUCH;
      for (const reach of RINGS) {
        for (let turn = 0; turn < TURNS; turn++) {
          const angle = (turn * 2 * Math.PI) / TURNS;
          const offset: Offset = [
            Math.cos(angle) * (reach + label.width / 2),
            Math.sin(angle) * (reach + label.height / 2),
            reach,
          ];
          // A line to its place, from a certain distance on, is one more
          let cost = reach * 0.12 + (reach > 60 ? 6 : 0);
          for (let m = end; m >= 0 && cost < least; m--) {
            const { t, spots } = moments[m]!;
            const spot = spots[index];
            if (t < label.from || !spot) continue;
            const box = boxOf(spot, label, offset);
            const weight = m === end ? LASTING : PASSING;
            if (
              m === end &&
              (box[0] < EDGE ||
                box[2] > FILM_WIDTH - EDGE ||
                box[1] < LAST_TOP ||
                box[3] > LAST_BOTTOM)
            ) {
              cost += TOO_MUCH;
            }
            for (let other = 0; other < labels.length; other++) {
              const place = spots[other];
              if (other === index || !place || t < labels[other]!.from) {
                continue;
              }
              const [x, y] = place;
              if (overlap(box, [x, y, x, y], PLACE_GAP)) cost += weight;
              const taken = offsets[other];
              if (
                taken &&
                overlap(box, boxOf(place, labels[other]!, taken), NAME_GAP)
              ) {
                cost += weight * 1.5;
              }
            }
          }
          if (cost < least) {
            least = cost;
            best = offset;
          }
        }
      }
      offsets[index] = best;
      total += least;
    }
    return { offsets, cost: total };
  };
  const last = moments[end]!.spots;
  const by = (value: (index: number) => number): number[] =>
    labels
      .map((_, index) => index)
      .sort(
        // The home base first, whatever the order
        (a, b) =>
          Number(labels[b]!.home) - Number(labels[a]!.home) ||
          value(a) - value(b),
      );
  const x = (index: number): number => last[index]?.[0] ?? 0;
  const y = (index: number): number => last[index]?.[1] ?? 0;
  const { offsets } = [
    by(() => 0),
    by(x),
    by((index) => -x(index)),
    by(y),
    by((index) => -y(index)),
    by((index) => -labels[index]!.width),
  ]
    .map(lay)
    .reduce((a, b) => (b.cost < a.cost ? b : a));
  labels.forEach((label, index) => (label.offset = offsets[index] ?? null));
}

/** A label at a moment of the film */
interface Shown {
  label: Label;
  /** Seconds since a flight landed at its place */
  age: number;
  strength: number;
  spot: readonly [number, number];
  /** Where its name is, and how much of that shows */
  box: Box | null;
  opacity: number;
}

/** A ring spreads from a place for so long as a flight lands there (s) */
const RING_S = 1.1;
/** Seconds between the moments the names are settled for */
const MOMENT_S = 0.75;

/** The words that name `places` over a film of `shot` */
export function filmNames(
  places: readonly FilmPlace[],
  flags: ReadonlyMap<string, CanvasImageSource>,
  shot: FilmShot,
): FilmWords {
  const labels = places.flatMap((place) => labelOf(place, flags) ?? []);
  const spotOf = (camera: FilmCamera, { x, y, up }: Label): Spot =>
    onFilm(camera, x, y, up * shot.lift);
  const moments: { t: number; spots: Spot[] }[] = [];
  for (let t = 0; t <= shot.seconds; t += MOMENT_S) {
    const camera = filmCamera(shot.view(t), shot.fov);
    moments.push({ t, spots: labels.map((label) => spotOf(camera, label)) });
  }
  settle(labels, moments);

  return (ctx, t, camera) => {
    const shown = labels.flatMap((label): Shown[] => {
      const age = t - label.from;
      const strength = label.home
        ? ease(...shot.opens, t)
        : ease(-0.05, 0.4, age);
      const spot = strength > 0 ? spotOf(camera, label) : null;
      if (!spot) return [];
      if (!label.offset)
        return [{ label, age, strength, spot, box: null, opacity: 0 }];
      const box = boxOf(spot, label, label.offset);
      // It goes before the edge of the picture cuts it, and it keeps from
      // the words of the start
      const beyond = Math.max(
        0,
        EDGE - box[0],
        box[2] - (FILM_WIDTH - EDGE),
        EDGE - box[1],
        box[3] - (FILM_HEIGHT - EDGE),
      );
      const clear =
        label.home || t > shot.title[1] ? 1 : ease(700, 760, box[1]);
      const opacity = strength * (1 - ease(0, 46, beyond)) * clear;
      return [{ label, age, strength, spot, box, opacity }];
    });
    ctx.save();
    // From a name further off a line leads to its place
    for (const { label, spot, box, opacity } of shown) {
      if (!box || opacity <= 0 || label.offset![2] < 40) continue;
      ctx.globalAlpha = opacity;
      for (const [color, width] of [
        ["rgba(8,13,21,.7)", 6],
        ["rgba(214,232,255,.8)", 2],
      ] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(...spot);
        ctx.lineTo(
          Math.min(box[2] - 6, Math.max(box[0] + 6, spot[0])),
          Math.min(box[3] - 4, Math.max(box[1] + 4, spot[1])),
        );
        ctx.stroke();
      }
    }
    for (const { label, age, strength, spot } of shown) {
      if (!label.home && age < RING_S) {
        const left = 1 - Math.max(0, age) / RING_S;
        ctx.globalAlpha = left ** 1.5;
        ctx.beginPath();
        ctx.arc(...spot, 10 + 58 * (1 - left * left), 0, 7);
        ctx.lineWidth = 4 * left + 1;
        ctx.strokeStyle = "#bfe9ff";
        ctx.stroke();
      }
      ctx.globalAlpha = strength;
      ctx.beginPath();
      ctx.arc(...spot, label.home ? 12 : 8, 0, 7);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = NAVY;
      ctx.stroke();
    }
    for (const { label, box, opacity, strength } of shown) {
      if (!box || opacity <= 0) continue;
      const size = label.home ? 1 : 0.86 + 0.14 * strength;
      const { width, height } = label;
      ctx.globalAlpha = opacity;
      ctx.drawImage(
        label.picture,
        (box[0] + box[2] - width * size) / 2,
        (box[1] + box[3] - height * size) / 2,
        width * size,
        height * size,
      );
    }
    ctx.restore();
  };
}

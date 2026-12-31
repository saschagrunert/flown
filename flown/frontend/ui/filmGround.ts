/**
 * The ground under a film of the story: the satellite imagery and the
 * elevation of the cover (ui/storyArt.ts), here as one square picture and a
 * grid of heights, which the graphics card lays out under the camera.
 */
import { mapRow, type FilmPlane } from "../calculations/filmTracks";
import { paintMap, type Square } from "./filmMap";
import { FILM_NIGHT } from "./filmShaders";
import {
  ELEVATION_TILE,
  relief,
  tileKey,
  type StoryAssets,
  type StoryTile,
} from "./storyArt";

/** How much of the cover's light and shade a moving picture takes */
const RELIEF_STRENGTH = 0.6;
/** and where there is nothing else to see */
const BARE_RELIEF = 0.2;
/** How bright the ground is, of 1 */
const BRIGHTNESS = 0.155;
/** No darker imagery is made brighter than this */
const MOST_GAIN = 1.5;
/** As dark as this is the sea, or no tile at all */
const DARK = 0.08;

export type Box = [west: number, north: number, east: number, south: number];

/** The ground of a film, north up */
export interface FilmGround {
  /** On the plane of the film */
  box: Box;
  picture: HTMLCanvasElement;
  /** What makes the picture as dark as the heat needs it */
  gain: number;
  /** Kilometres above the sea, `size` rows of as many from the north-west */
  heights: Float32Array<ArrayBuffer>;
  size: number;
  /** The map over all of it, clear where there is none */
  map: HTMLCanvasElement;
  /** A sharper one around the home base, and where that is, as `box` */
  field: HTMLCanvasElement;
  fieldBox: Box;
}

/** The tiles of a ground that arrived, by their keys */
export interface GroundAssets extends Pick<StoryAssets, "tiles" | "elevation"> {
  /** Vector tiles, for a film whose ground has a map */
  map: ReadonlyMap<string, Uint8Array>;
}

/** The square of tiles a film lies on */
export interface GroundTiles {
  /** Of the imagery; the elevation is a level coarser */
  zoom: number;
  column: number;
  row: number;
  /** Tiles to a side, an even number */
  count: number;
}

/** So many tiles across show the ground, and a few more to make it even */
const TILES_ACROSS = 10;
/** The deepest level the imagery has detail in (ui/satellite.ts) */
const DEEPEST = 14;
/** The pixels to a side of a tile of the imagery */
const IMAGERY_TILE = 256;
/** The points to a side of the ground's mesh */
const MESH = 448;

/**
 * The tiles around the point (x, y) of `plane`, whose middle is `home`,
 * `reach` kilometres to each side
 */
export function groundTiles(
  plane: FilmPlane,
  [lat, lng]: readonly [number, number],
  x: number,
  y: number,
  reach: number,
): GroundTiles {
  const zoom = Math.max(
    1,
    Math.min(
      DEEPEST,
      Math.floor(Math.log2((TILES_ACROSS * plane.world) / (2 * reach))),
    ),
  );
  const tiles = 2 ** zoom;
  const side = (reach / plane.world) * tiles;
  const across = ((lng + 180) / 360 + x / plane.world) * tiles;
  const down = (mapRow(lat) - y / plane.world) * tiles;
  // Even, so a tile of the elevation lies under four of them
  const even = (value: number): number => 2 * Math.floor(value / 2);
  const column = even(across - side);
  const row = even(down - side);
  const count =
    2 * Math.ceil(Math.max(across + side - column, down + side - row) / 2);
  return { zoom, column, row, count };
}

/** The tiles of a square, as its imagery has them, up to the poles */
export function tilesIn({
  zoom,
  column,
  row,
  count,
}: GroundTiles): StoryTile[] {
  const tiles: StoryTile[] = [];
  for (let y = row; y < row + count; y++) {
    if (y < 0 || y >= 2 ** zoom) continue;
    for (let x = column; x < column + count; x++) tiles.push([zoom, x, y]);
  }
  return tiles;
}

const coarser = ({ zoom, column, row, count }: GroundTiles): GroundTiles => ({
  zoom: zoom - 1,
  column: column / 2,
  row: row / 2,
  count: count / 2,
});

/** What to load of the elevation for a ground, beside its imagery */
export const groundElevation = (tiles: GroundTiles): StoryTile[] =>
  tilesIn(coarser(tiles));

/** The pixels to a side of the map: all of it, and around the home base */
const MAP_SIDE = 3072;
/** As many as a canvas may have on an iPhone */
const FIELD_SIDE = 4096;
/** The tiles to a side around the home base, 1.5 km each in Europe */
const FIELD_TILES = 4;

/** A box no film gets to */
export const NOWHERE: Box = [1e6, 1e6 + 1, 1e6 + 1, 1e6];

/** The tiles around the home base, which lies in the middle two of a side */
function fieldTiles([lat, lng]: readonly [number, number]): GroundTiles {
  const first = (part: number): number =>
    Math.round(part * 2 ** DEEPEST) - FIELD_TILES / 2;
  return {
    zoom: DEEPEST,
    column: first((lng + 180) / 360),
    row: first(mapRow(lat)),
    count: FIELD_TILES,
  };
}

/** What to load for the map over a ground */
export const groundMap = (
  tiles: GroundTiles,
  home: readonly [number, number],
): StoryTile[] => [...tilesIn(coarser(tiles)), ...tilesIn(fieldTiles(home))];

/** Where a square of tiles is on the plane */
export function boxOf(
  { zoom, column, row, count }: GroundTiles,
  plane: FilmPlane,
  [lat, lng]: readonly [number, number],
): Box {
  const km = (part: number): number => part * plane.world;
  const west = km(column / 2 ** zoom - (lng + 180) / 360);
  const north = km(mapRow(lat) - row / 2 ** zoom);
  const width = km(count / 2 ** zoom);
  return [west, north, west + width, north - width];
}

/** The map of a ground, from the tiles that arrived */
function mapOver(
  tiles: GroundTiles,
  loaded: ReadonlyMap<string, Uint8Array>,
  plane: FilmPlane,
  home: readonly [number, number],
): Pick<FilmGround, "map" | "field" | "fieldBox"> {
  const drawn = (
    square: GroundTiles,
    most: number,
    under?: (
      ctx: CanvasRenderingContext2D,
      tile: StoryTile,
      at: Square,
    ) => void,
  ): HTMLCanvasElement => {
    const canvas = document.createElement("canvas");
    const { zoom, column, row, count } = square;
    const side = Math.floor(most / count);
    const squareOf = ([, x, y]: StoryTile): Square => ({
      left: (x - column) * side,
      top: (y - row) * side,
      side,
    });
    const parts = tilesIn(square).flatMap((tile) => {
      const bytes = loaded.get(tileKey(tile));
      return bytes ? [{ bytes, square: squareOf(tile) }] : [];
    });
    // Nothing on it needs no more than a pixel
    canvas.width = canvas.height = parts.length ? count * side : 1;
    const ctx = canvas.getContext("2d");
    const metres = (plane.world * 1000) / 2 ** zoom / side;
    if (ctx && parts.length) {
      for (const tile of tilesIn(square)) {
        if (!loaded.has(tileKey(tile))) under?.(ctx, tile, squareOf(tile));
      }
      paintMap(ctx, parts, metres);
    }
    return canvas;
  };
  const near = fieldTiles(home);
  const far = coarser(tiles);
  const map = drawn(far, MAP_SIDE);
  // A tile that is missing around the home base is cut out of the whole
  const field = drawn(near, FIELD_SIDE, (ctx, [zoom, x, y], at) => {
    const part = 2 ** (far.zoom - zoom);
    const size = map.width / far.count;
    ctx.drawImage(
      map,
      (x * part - far.column) * size,
      (y * part - far.row) * size,
      part * size,
      part * size,
      at.left,
      at.top,
      at.side,
      at.side,
    );
  });
  return {
    map,
    field,
    // The other one shows where nothing of it arrived
    fieldBox: field.width > 1 ? boxOf(near, plane, home) : NOWHERE,
  };
}

const night = FILM_NIGHT.map((part) => Math.round(part * 255)).join(",");

/** The imagery of a square of tiles; the night where one did not arrive */
export function laidOut(
  square: GroundTiles,
  imagery: ReadonlyMap<string, CanvasImageSource>,
  over?: (ctx: CanvasRenderingContext2D) => void,
): HTMLCanvasElement {
  const { column, row, count } = square;
  const picture = document.createElement("canvas");
  const side = (picture.width = picture.height = count * IMAGERY_TILE);
  const ctx = picture.getContext("2d");
  if (!ctx) return picture;
  ctx.fillStyle = `rgb(${night})`;
  ctx.fillRect(0, 0, side, side);
  for (const tile of tilesIn(square)) {
    const image = imagery.get(tileKey(tile));
    if (!image) continue;
    ctx.drawImage(
      image,
      (tile[1] - column) * IMAGERY_TILE,
      (tile[2] - row) * IMAGERY_TILE,
      IMAGERY_TILE,
      IMAGERY_TILE,
    );
  }
  over?.(ctx);
  // The hue of the map's navy over it
  ctx.globalCompositeOperation = "color";
  ctx.fillStyle = "rgba(24,52,92,.8)";
  ctx.fillRect(0, 0, side, side);
  return picture;
}

/**
 * The ground from the tiles that arrived. Where none did it is the night
 * the film fades into, and level at `up` kilometres, as the home base lies.
 */
export function filmGround(
  tiles: GroundTiles,
  { tiles: imagery, elevation, map }: GroundAssets,
  plane: FilmPlane,
  home: readonly [number, number],
  up: number,
): FilmGround {
  const { column, row, count } = tiles;
  const shade = relief(groundElevation(tiles), elevation);
  const picture = laidOut(tiles, imagery, (ctx) => {
    if (!shade) return;
    ctx.imageSmoothingQuality = "high";
    ctx.globalAlpha = imagery.size ? RELIEF_STRENGTH : BARE_RELIEF;
    const scale = (2 * IMAGERY_TILE) / ELEVATION_TILE;
    ctx.drawImage(
      shade.canvas,
      (2 * shade.column - column) * IMAGERY_TILE,
      (2 * shade.row - row) * IMAGERY_TILE,
      shade.canvas.width * scale,
      shade.canvas.height * scale,
    );
    ctx.globalAlpha = 1;
  });
  const heights = new Float32Array(MESH * MESH).fill(up);
  if (shade) {
    const { metres, canvas } = shade;
    const cell = ((count / 2) * ELEVATION_TILE) / MESH;
    const left = (shade.column - column / 2) * ELEVATION_TILE;
    const top = (shade.row - row / 2) * ELEVATION_TILE;
    for (let y = 0; y < MESH; y++) {
      for (let x = 0; x < MESH; x++) {
        heights[y * MESH + x] =
          average(
            metres,
            canvas.width,
            x * cell - left,
            y * cell - top,
            cell,
          ) ?? up;
      }
    }
  }
  return {
    ...mapOver(tiles, map, plane, home),
    box: boxOf(tiles, plane, home),
    picture,
    gain: gainOf(picture),
    heights,
    size: MESH,
  };
}

/** The pixels to a side the ground is measured by */
const SAMPLE = 32;

/**
 * What brings the middle of the ground's brightnesses to BRIGHTNESS: the
 * sea is black and snow white, and a field in between
 */
function gainOf(picture: HTMLCanvasElement): number {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SAMPLE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 1;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture, 0, 0, SAMPLE, SAMPLE);
  const { data } = ctx.getImageData(0, 0, SAMPLE, SAMPLE);
  const levels: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    const level = (data[i]! + data[i + 1]! + data[i + 2]!) / 3 / 255;
    if (level > DARK) levels.push(level);
  }
  levels.sort((a, b) => a - b);
  const middle = levels[levels.length >> 1];
  return middle ? Math.min(MOST_GAIN, BRIGHTNESS / middle) : 1;
}

/** The mean of a square of `metres` in kilometres; null for none known */
function average(
  metres: Float32Array,
  width: number,
  left: number,
  top: number,
  side: number,
): number | null {
  let sum = 0;
  let known = 0;
  for (let y = Math.floor(top); y < top + side; y++) {
    for (let x = Math.floor(left); x < left + side; x++) {
      const value = x < 0 || x >= width || y < 0 ? NaN : metres[y * width + x];
      if (value === undefined || Number.isNaN(value)) continue;
      sum += value;
      known++;
    }
  }
  return known ? sum / known / 1000 : null;
}

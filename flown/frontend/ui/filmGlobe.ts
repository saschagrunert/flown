/**
 * The whole Earth a film begins on: the satellite imagery around the home
 * base in a few squares, each of them finer and smaller than the one
 * before, the last of which is the ground of the film itself. A ball is
 * drawn from them (FILM_GLOBE_FRAGMENT) while the camera is far away.
 */
import { mapRow, type FilmPlane } from "../calculations/filmTracks";
import { DEGREES_TO_RADIANS } from "../utils/geometry";
import { boxOf, laidOut, NOWHERE, tilesIn } from "./filmGround";
import type { Box, GroundTiles } from "./filmGround";
import { tileKey, type StoryTile } from "./storyArt";

/** The level the world is loaded at, all of it, and its tiles to a side */
const WORLD_ZOOM = 3;
const SIDE = 2 ** WORLD_ZOOM;
/** So many levels a square may be finer than the one before */
const STEP = 3;
/** So many squares are between the world and the ground at most */
const BETWEEN = 2;

/** The picture of a square of the map, and where it is on the plane */
interface GlobeSquare {
  picture: HTMLCanvasElement;
  box: Box;
}

export interface FilmGlobe {
  world: GlobeSquare;
  /** From coarse to fine; those there is no use for are NOWHERE */
  between: [GlobeSquare, GlobeSquare];
  /** Where the ground is that goes on top, NOWHERE if it has a hole */
  ground: Box;
  /** Degrees north of the home base */
  lat: number;
}

/**
 * What the shaders take of a latitude (u_lat): its sine, its cosine, and how
 * far north of the equator it is on the map, where a turn around the world is
 * 2 pi
 */
export function globeLatitude(degrees: number): [number, number, number] {
  const sine = Math.sin(degrees * DEGREES_TO_RADIANS);
  return [sine, Math.cos(degrees * DEGREES_TO_RADIANS), Math.atanh(sine)];
}

/** The squares of a globe over the ground of `tiles`: the world first */
function squaresOf(
  tiles: GroundTiles,
  [lat, lng]: readonly [number, number],
): GroundTiles[] {
  const squares = [{ zoom: WORLD_ZOOM, column: 0, row: 0, count: SIDE }];
  const levels = tiles.zoom - WORLD_ZOOM;
  const between = Math.max(0, Math.min(BETWEEN, Math.ceil(levels / STEP) - 1));
  for (let index = 1; index <= between; index++) {
    const zoom = WORLD_ZOOM + Math.round((levels * index) / (between + 1));
    const first = (part: number): number =>
      Math.round(part * 2 ** zoom) - SIDE / 2;
    squares.push({
      zoom,
      column: first((lng + 180) / 360),
      row: first(mapRow(lat)),
      count: SIDE,
    });
  }
  return squares;
}

/** What to load of the imagery for a globe over the ground of `tiles` */
export const globeImagery = (
  tiles: GroundTiles,
  home: readonly [number, number],
): StoryTile[] => squaresOf(tiles, home).flatMap(tilesIn);

/** The globe, or null where a part of the world is missing */
export function filmGlobe(
  tiles: GroundTiles,
  imagery: ReadonlyMap<string, CanvasImageSource>,
  plane: FilmPlane,
  home: readonly [number, number],
): FilmGlobe | null {
  const squares = squaresOf(tiles, home);
  const complete = (square: GroundTiles): boolean =>
    tilesIn(square).every((tile) => imagery.has(tileKey(tile)));
  const [world, ...between] = squares.map((square) => ({
    all: complete(square),
    make: (): GlobeSquare => ({
      picture: laidOut(square, imagery),
      box: boxOf(square, plane, home),
    }),
  }));
  if (!world?.all) return null;
  // One with a hole would show the night there, and the one before does not
  const whole = between.filter(({ all }) => all).map(({ make }) => make());
  const none = (): GlobeSquare => {
    const picture = document.createElement("canvas");
    picture.width = picture.height = 1;
    return { picture, box: NOWHERE };
  };
  return {
    world: world.make(),
    between: [whole[0] ?? none(), whole[1] ?? none()],
    ground: complete(tiles) ? boxOf(tiles, plane, home) : NOWHERE,
    lat: home[0],
  };
}

/**
 * Makes a film of the story (features/storyFilms.ts): lays its flights and
 * its ground out, and hands its words over to the renderer.
 */
import {
  fromGlobe,
  homeShot,
  yearShot,
  type FilmShot,
} from "../calculations/filmShot";
import {
  eastings,
  FILM_POINT,
  filmPlane,
  smoothTrack,
  type FilmFix,
  type FilmPlane,
} from "../calculations/filmTracks";
import type { FilmCardWords, StoryFilm } from "../features/storyFilms";
import { placeOf } from "../features/story";
import { FEET_TO_METERS } from "../utils/constants";
import { formatNumber } from "../utils/formatters";
import {
  filmGround,
  groundElevation,
  tilesIn,
  groundMap,
  groundTiles,
  type FilmGround,
  type GroundAssets,
} from "./filmGround";
import { filmGlobe, globeImagery } from "./filmGlobe";
import { drawFlag, filmNames } from "./filmNames";
import {
  createFilmRenderer,
  type FilmCard,
  type FilmRenderer,
} from "./filmRenderer";
import {
  CREDIT,
  IMAGERY_CREDIT,
  M,
  MUTED,
  NOTE_Y,
  put,
  RELIEF_CREDIT,
  tileKey,
  words,
  type StoryTile,
} from "./storyArt";

/** Loads tiles of the ground; what does not arrive is left out */
export type LoadGround = (
  imagery: readonly StoryTile[],
  elevation: readonly StoryTile[],
  map: readonly StoryTile[],
) => Promise<GroundAssets>;

/** What OpenFreeMap asks for in a video */
const MAP_CREDIT = "Map: OpenFreeMap © OpenMapTiles, data from OpenStreetMap";

/** Kilometres between the points of a flight, over a continent and at home */
const REPLAY_STEP = 0.45;
const HOME_STEP = 0.045;
const TAXI_STEP = 0.01;
/** A year of short hops is drawn finer, by how far its flights reach (km) */
const REPLAY_REACH = 600;

/** The baseline of the last line of the credit, as on the cover */
const CREDIT_Y = 1876;
/** A flag of the end, and how far it is to the next */
const FLAG = [72, 54] as const;
const FLAG_STEP = 88;
/** As many as fit beside each other */
const MOST_FLAGS = 10;

/**
 * So many points are drawn at most, which is 10 MB of them: a log of many
 * years is drawn in longer steps
 */
const MOST_POINTS = 400_000;

/**
 * The kilometres the home base lies at, by the nearest end of a flight the
 * build knows the ground of; without any, by the altitude of the nearest
 */
function homeHeight(
  tracks: readonly (readonly FilmFix[])[],
  plane: FilmPlane,
): number {
  const ends = tracks.flatMap((track) => [track[0]!, track.at(-1)!]);
  const known = ends.filter(({ groundFt }) => groundFt !== undefined);
  let nearest = Infinity;
  let feet = 0;
  for (const fix of known.length ? known : ends) {
    const km = Math.hypot(plane.x(fix.lng), plane.y(fix.lat));
    if (km < nearest) [nearest, feet] = [km, fix.groundFt ?? fix.ft];
  }
  // Not under the sea, which the ground of a film ends at
  return (Math.max(0, feet) * FEET_TO_METERS) / 1000;
}

/** How many times `step` it takes for `tracks` to keep to MOST_POINTS */
function coarser(
  tracks: readonly (readonly FilmFix[])[],
  plane: FilmPlane,
  step: number,
): number {
  let km = 0;
  for (const track of tracks) {
    const east = eastings(track, plane);
    track.forEach(({ lat }, index) => {
      const before = track[index - 1];
      if (!before) return;
      km += Math.hypot(
        east[index]! - east[index - 1]!,
        plane.y(lat) - plane.y(before.lat),
      );
    });
  }
  return Math.max(1, km / step / MOST_POINTS);
}

const secondsOf = (track: readonly FilmFix[]): number => track.at(-1)?.s ?? 0;

/** The flights of `film` as points, and the shot that plays them */
function lay(
  film: StoryFilm,
  plane: FilmPlane,
  up: number,
): { tracks: Float32Array[]; shot: FilmShot } {
  const durations = film.tracks.map(secondsOf);
  if (film.id === "home") {
    const times = coarser(film.tracks, plane, HOME_STEP);
    const smooth = (track: readonly FilmFix[]): Float32Array =>
      smoothTrack(
        track,
        plane,
        HOME_STEP * times,
        [2.6, 6, 4],
        TAXI_STEP * times,
      );
    const points = new Map(
      film.tracks.map((track) => [track, smooth(track)] as const),
    );
    const tracks = [...points.values()];
    const rounds = film.rounds.flatMap((round) => points.get(round) ?? []);
    return { tracks, shot: homeShot(tracks, durations, rounds, up) };
  }
  const reach = film.tracks.reduce(
    (most, track) =>
      track.reduce(
        (far, { lat, lng }) =>
          Math.max(far, Math.hypot(plane.x(lng), plane.y(lat))),
        most,
      ),
    0,
  );
  const step = REPLAY_STEP * Math.min(1, Math.max(0.1, reach / REPLAY_REACH));
  const times = coarser(film.tracks, plane, step);
  const tracks = film.tracks.map((track) =>
    smoothTrack(track, plane, step * times, [1.6, 6, 3]),
  );
  return { tracks, shot: yearShot(tracks, durations, up) };
}

/**
 * The middle of the ground a film needs, and how far it goes to each side
 * (km): it lies around the end of its view as around the home base
 */
function groundOf({ view, end }: FilmShot): [number, number, number] {
  // The nearer the camera, the flatter it looks to the horizon
  const home = view(0).distance * 1.8;
  const all = end.distance * 0.32;
  const around = (at: number): [middle: number, reach: number] => {
    const from = Math.min(-home, at - all);
    const to = Math.max(home, at + all);
    return [(from + to) / 2, (to - from) / 2];
  };
  const [x, east] = around(end.at[0]);
  const [y, north] = around(end.at[1]);
  return [x, y, Math.max(east, north, 15)];
}

/** The words of a card, its figure counted as far as `counted` */
function cardOf(
  { label, figure, counts, unit, notes }: FilmCardWords,
  more: (ctx: CanvasRenderingContext2D) => void = () => undefined,
): FilmCard {
  return (ctx, counted) => {
    const shown =
      counts === undefined ? figure : formatNumber(counts * counted);
    words(ctx, { label, figure: shown, unit }, notes);
    more(ctx);
  };
}

/** The first second of the film at which its clock has come to `second` */
function momentOf({ clock, seconds }: FilmShot, second: number): number {
  let [from, to] = [0, seconds];
  for (let round = 0; round < 24; round++) {
    const middle = (from + to) / 2;
    if (clock(middle) < second) from = middle;
    else to = middle;
  }
  return to;
}

/**
 * The kilometres the ground is above the sea at a point of the plane, and
 * at the side of the ground for one beyond it
 */
function groundAt({ box, heights, size }: FilmGround, x: number, y: number) {
  const [west, north, east, south] = box;
  const cell = (part: number) =>
    Math.max(0, Math.min(size - 1, Math.floor(part * size)));
  const column = cell((x - west) / (east - west));
  const row = cell((y - north) / (south - north));
  return heights[row * size + column] ?? 0;
}

/** Make `film` ready to be drawn, on the ground `load` finds for it */
export async function makeStoryFilm(
  film: StoryFilm,
  flags: ReadonlyMap<string, CanvasImageSource>,
  load: LoadGround,
): Promise<FilmRenderer> {
  const plane = filmPlane(film.home);
  const up = homeHeight(film.tracks, plane);
  const { tracks, shot: grounded } = lay(film, plane, up);
  const tiles = groundTiles(plane, film.home, ...groundOf(grounded));
  // Only the traffic at the home base is seen from near enough for it
  const map = film.id === "home" ? groundMap(tiles, film.home) : [];
  const assets = await load(tilesIn(tiles), groundElevation(tiles), map);
  const ground = filmGround(tiles, assets, plane, film.home, up);
  // A build without the ground knows none under the flights, but the film
  // has it: a log some metres too low would be drawn under it
  if (assets.elevation.size) {
    film.tracks.forEach((track, index) => {
      if (track.some(({ groundFt }) => groundFt !== undefined)) return;
      const points = tracks[index]!;
      for (let at = 0; at < points.length; at += FILM_POINT) {
        points[at + 4] = groundAt(ground, points[at]!, points[at + 1]!);
      }
    });
  }
  // Only the flights of the year begin on the globe, whose tiles come after
  // the ground, for that one is seen for longer
  const far =
    film.id === "replay" && assets.tiles.size
      ? await load(
          globeImagery(tiles, film.home).filter(
            (tile) => !assets.tiles.has(tileKey(tile)),
          ),
          [],
          [],
        )
      : null;
  const globe =
    far &&
    filmGlobe(
      tiles,
      new Map([...assets.tiles, ...far.tiles]),
      plane,
      film.home,
    );
  const shot = globe ? fromGlobe(grounded) : grounded;
  for (const tile of [
    ...assets.tiles.values(),
    ...assets.elevation.values(),
    ...(far?.tiles.values() ?? []),
  ]) {
    tile.close();
  }
  // The licences of what the ground is made of ask for it
  const credit = [
    ...(assets.tiles.size ? IMAGERY_CREDIT : []),
    ...(assets.map.size ? [MAP_CREDIT] : []),
    ...(assets.elevation.size ? [RELIEF_CREDIT] : []),
  ];
  const [homeLat, homeLng] = film.home;
  const places = film.places.map(({ airport, reached }) => {
    const [east, north] = [plane.x(airport.lon), plane.y(airport.lat)];
    const isHome = airport.lat === homeLat && airport.lon === homeLng;
    const country = airport.country;
    // The country of a name says something only where it is another one,
    // or the one they all set off from
    const abroad = film.countries.length > 0 && country !== film.countries[0];
    return {
      name: placeOf(airport),
      ...(country && (abroad || (isHome && film.countries.length > 0))
        ? { country }
        : {}),
      x: east,
      y: north,
      up: groundAt(ground, east, north),
      from: isHome ? 0 : momentOf(shot, reached),
      home: isHome,
    };
  });
  return createFilmRenderer({
    shot,
    tracks,
    ground,
    ...(globe ? { globe } : {}),
    ...(film.title ? { title: cardOf(film.title) } : {}),
    card: cardOf(film.card, (ctx) => {
      film.countries
        .flatMap((country) => flags.get(country) ?? [])
        .slice(0, MOST_FLAGS)
        .forEach((flag, index) =>
          drawFlag(ctx, flag, M + index * FLAG_STEP, NOTE_Y + 34, ...FLAG),
        );
      credit.forEach((line, index) =>
        put(
          ctx,
          line,
          M,
          CREDIT_Y - (credit.length - 1 - index) * 30,
          CREDIT,
          MUTED,
          "left",
          true,
        ),
      );
    }),
    ...(places.length ? { names: filmNames(places, flags, shot) } : {}),
  });
}

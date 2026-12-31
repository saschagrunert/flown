/**
 * The films of the story: what each says and what it is of. One plays every
 * flight of the selection at once, the other the traffic at its home base.
 * Like the slides (features/story.ts) they are of the selected year alone,
 * and never say when a flight was: on the clock of a film each flight
 * begins at its own first fix.
 */
import {
  fieldTraffic,
  filmTracks,
  type FieldTraffic,
  type FilmFix,
} from "../calculations/filmTracks";
import type { Airport } from "../types";
import { NAUTICAL_MILES_TO_KM } from "../utils/constants";
import { formatNumber } from "../utils/formatters";
import type { Coordinate } from "../utils/geometry";
import { wholeHours } from "../utils/statsFormat";
import {
  codeOf,
  nauticalMiles,
  placeOf,
  type Story,
  type StoryInput,
} from "./story";

/** The words over a film, at its start or at its end */
export interface FilmCardWords {
  label: string;
  figure: string;
  /** What the figure counts up to, for one that does */
  counts?: number;
  unit: string;
  notes: string[];
}

export interface StoryFilm {
  id: "replay" | "home";
  /** Names it before it is made, and says what it shows */
  name: string;
  about: string;
  /** What it begins with, for one that says something there */
  title?: FilmCardWords;
  card: FilmCardWords;
  /** The middle of the plane it is laid out on */
  home: Coordinate;
  tracks: FilmFix[][];
  /** Those of `tracks` that are rounds at the home base */
  rounds: FilmFix[][];
  /** The places it names, and the second of its clock each is reached at */
  places: { airport: Airport; reached: number }[];
  /** The countries whose flags its end shows */
  countries: string[];
}

/** There is no room for more names than this in one picture */
const MOST_NAMES = 60;

const plural = (count: number, one: string): string =>
  `${formatNumber(count)} ${one}${count === 1 ? "" : "s"}`;

/** The films there are of a story; none without a clock to play them by */
export function storyFilms(input: StoryInput, story: Story): StoryFilm[] {
  const tracks = filmTracks(input.paths, input.segments);
  const { period, home, origin } = story;
  if (tracks.size === 0 || !origin) return [];
  const films = [replayFilm(input, story, tracks, origin)];
  if (home) {
    const at: Coordinate = [home.lat, home.lon];
    const traffic = fieldTraffic(tracks.values(), at, home.elevation_ft);
    if (traffic.tracks.length > 0) {
      films.push(homeFilm(home, period, at, traffic));
    }
  }
  return films;
}

function replayFilm(
  { paths, stats, aircraft }: StoryInput,
  { period, airports, countries, km }: Story,
  tracks: ReadonlyMap<number, FilmFix[]>,
  home: Coordinate,
): StoryFilm {
  // When the first flight that ends at an airport lands there; one that
  // flights only begin at is there from the start, as they are
  const reached = new Map<string, number>();
  const visits = new Map<string, number>();
  for (const { id, end_airport: name } of paths) {
    const landed = tracks.get(id)?.at(-1)?.s;
    if (landed === undefined || !name) continue;
    visits.set(name, (visits.get(name) ?? 0) + 1);
    reached.set(name, Math.min(landed, reached.get(name) ?? Infinity));
  }
  for (const { id, start_airport: name } of paths) {
    if (!name || !tracks.has(id) || reached.has(name)) continue;
    visits.set(name, 1);
    reached.set(name, 0);
  }
  const isHome = ({ lat, lon }: Airport): boolean =>
    lat === home[0] && lon === home[1];
  // The home base, and the others by how often it went there: the first
  // ones get the best places for their names
  const named = airports
    .filter(({ name }) => reached.has(name))
    .sort(
      (a, b) =>
        Number(isHome(b)) - Number(isHome(a)) ||
        visits.get(b.name)! - visits.get(a.name)!,
    )
    .slice(0, MOST_NAMES);
  // As on the cover (buildStory): not the hours of some of the flights
  const hours =
    (stats.timed_paths ?? stats.num_paths) < stats.num_paths
      ? 0
      : wholeHours(stats.total_flight_time_seconds ?? 0);
  const flights = plural(stats.num_paths, "flight");
  return {
    id: "replay",
    name: `Replay of ${period === "All years" ? "all years" : period}`,
    about: flights,
    card: {
      label: [
        period === "All years" ? "Flight History" : `${period} in Flight`,
        ...(aircraft === "all" ? [] : [aircraft]),
      ].join(" · "),
      figure: formatNumber(km / NAUTICAL_MILES_TO_KM),
      counts: km / NAUTICAL_MILES_TO_KM,
      unit: nauticalMiles(km / NAUTICAL_MILES_TO_KM),
      notes: [
        [
          flights,
          ...(hours ? [plural(hours, "hour")] : []),
          ...(countries.length > 1 ? [`${countries.length} countries`] : []),
        ].join(", "),
      ],
    },
    home,
    tracks: [...tracks.values()],
    rounds: [],
    places: named.map((airport) => ({
      airport,
      reached: reached.get(airport.name)!,
    })),
    countries: countries.length > 1 ? countries : [],
  };
}

function homeFilm(
  home: Airport,
  period: string,
  at: Coordinate,
  { tracks, rounds, departures, arrivals }: FieldTraffic,
): StoryFilm {
  const place = placeOf(home);
  const code = codeOf(home);
  const summary = [
    ...(departures ? [`${formatNumber(departures)} out`] : []),
    ...(arrivals ? [`${formatNumber(arrivals)} in`] : []),
    ...(rounds.length ? [plural(rounds.length, "round")] : []),
  ].join(", ");
  return {
    id: "home",
    name: `Traffic at ${code}`,
    about: summary,
    title: {
      label: "Home base",
      figure: code,
      unit: code === place ? period : `${place}, ${period}`,
      notes: [],
    },
    card: {
      label: code === place ? place : `${code} - ${place}`,
      figure: formatNumber(tracks.length),
      counts: tracks.length,
      unit: summary,
      notes: [],
    },
    home: at,
    tracks,
    rounds,
    places: [],
    countries: [],
  };
}

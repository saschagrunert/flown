import { describe, expect, it } from "vitest";
import {
  buildStory,
  type StoryInput,
} from "../../../../flown/frontend/features/story";
import {
  storyFilms,
  type StoryFilm,
} from "../../../../flown/frontend/features/storyFilms";
import type { Airport } from "../../../../flown/frontend/types";
import {
  flightOf,
  HOME,
  LANDING,
  placeAt,
  ROUND,
  TAXI_IN,
  TAXI_OUT,
  wayIn,
  wayOut,
  type Fix,
} from "../../filmFixtures";

const [lat, lon] = placeAt(30, 0);
const AWAY: Airport = {
  name: "LKAA Away",
  code: "LKAA",
  country: "CZ",
  lat,
  lon,
};

function inputOf(
  flights: { from: Airport; to: Airport; fixes: Fix[] }[],
  fields: Partial<StoryInput> = {},
): StoryInput {
  return {
    year: "2026",
    aircraft: "all",
    stats: {
      total_points: 100,
      num_paths: flights.length,
      num_airports: 2,
      airport_names: [HOME.name, AWAY.name],
      num_aircraft: 1,
      aircraft_list: [],
      total_distance_km: 185.2,
      total_distance_nm: 100,
      total_flight_time_seconds: 2 * 3600 + 60,
    },
    fleet: [],
    paths: flights.map(({ from, to }, id) => ({
      id,
      start_airport: from.name,
      end_airport: to.name,
    })),
    segments: flights.flatMap(({ fixes }, id) => flightOf(id, fixes)),
    airports: new Map([HOME, AWAY].map((airport) => [airport.name, airport])),
    homeBase: HOME.name,
    newAreaKm2: null,
    ...fields,
  };
}
const filmsOf = (input: StoryInput) => storyFilms(input, buildStory(input));

const OUT = { from: HOME, to: AWAY, fixes: [...TAXI_OUT, ...wayOut(30)] };
const BACK = {
  from: AWAY,
  to: HOME,
  fixes: [...wayIn(30), ...LANDING, ...TAXI_IN],
};
const PATTERN = {
  from: HOME,
  to: HOME,
  fixes: [...TAXI_OUT, ...ROUND, ...ROUND, ...TAXI_IN],
};

describe("the films of the story", () => {
  it("are the replay of the selection and the traffic at its home base", () => {
    const films = filmsOf(inputOf([OUT, PATTERN, BACK]));
    expect(films.map(({ id, name, about }) => [id, name, about])).toEqual([
      ["replay", "Replay of 2026", "3 flights"],
      ["home", "Traffic at EDAQ", "1 out, 1 in, 2 rounds"],
    ]);
  });

  it("say at the end what they showed", () => {
    const [replay, home] = filmsOf(inputOf([OUT, PATTERN, BACK]));
    // What it is of is only said here
    expect(replay!.title).toBeUndefined();
    expect(replay!.card).toMatchObject({
      label: "2026 in Flight",
      figure: "100",
      unit: "nautical miles",
      notes: ["3 flights, 2 hours, 2 countries"],
    });
    expect(home!.card).toMatchObject({
      label: "EDAQ - Halle-Oppin",
      figure: "4",
      counts: 4,
      unit: "1 out, 1 in, 2 rounds",
      notes: [],
    });
    expect(home!.tracks).toHaveLength(4);
    expect(home!.title).toMatchObject({
      figure: "EDAQ",
      unit: "Halle-Oppin, 2026",
    });
  });

  it("count no hours beside flights that have none", () => {
    const input = inputOf([OUT, PATTERN, BACK]);
    input.stats.timed_paths = 2;
    const [replay] = filmsOf(input);
    expect(replay!.card.notes).toEqual(["3 flights, 2 countries"]);
  });

  it("names a place when the first flight lands there", () => {
    const [replay] = filmsOf(inputOf([OUT, BACK]));
    const landed = replay!.tracks[0]!.at(-1)!.s;
    const away = replay!.places.find(({ airport }) => airport === AWAY)!;
    expect(away.reached).toBe(landed);
    expect(replay!.places).toHaveLength(2);
    expect(replay!.countries).toEqual(["DE", "CZ"]);
  });

  it("does not name a place before the flight there has landed", () => {
    const reachedOf = (...flights: Parameters<typeof inputOf>[0]): number => {
      const [replay] = filmsOf(inputOf(flights));
      return replay!.places.find(({ airport }) => airport === AWAY)!.reached;
    };
    // Whichever comes first in the log
    expect(reachedOf(BACK, OUT)).toBe(reachedOf(OUT, BACK));
    // Where flights only begin it is there from the start
    expect(reachedOf(BACK)).toBe(0);
  });

  it("names the home base first, and only so many places", () => {
    const strips = Array.from({ length: 70 }, (_, index): Airport => {
      const [lat, lon] = placeAt(30, index);
      return { name: `Strip ${index}`, lat, lon };
    });
    const often = strips[69]!;
    const input = inputOf(
      [...strips, often].map((to) => ({ ...OUT, to })),
      { airports: new Map([HOME, ...strips].map((at) => [at.name, at])) },
    );
    input.stats.airport_names = [...strips, HOME].map(({ name }) => name);
    const [{ places }] = filmsOf(input) as [StoryFilm];
    expect(places).toHaveLength(60);
    expect(places.slice(0, 2).map(({ airport }) => airport)).toEqual([
      HOME,
      often,
    ]);
  });

  it("shows no flags where there is one country", () => {
    const input = inputOf([PATTERN]);
    input.stats.airport_names = [HOME.name];
    const [replay] = filmsOf(input);
    expect(replay!.countries).toEqual([]);
    expect(replay!.card.notes).toEqual(["1 flight, 2 hours"]);
  });

  it("says so where they are of all years", () => {
    const [replay] = filmsOf(inputOf([PATTERN], { year: "all" }));
    expect(replay!.name).toBe("Replay of all years");
  });

  it("are none without a clock, and no traffic without a home base", () => {
    const still = inputOf([PATTERN]);
    still.segments = still.segments.map((segment) => ({
      ...segment,
      groundspeed_knots: 0,
    }));
    expect(filmsOf(still)).toEqual([]);
    const strange = inputOf([OUT], { homeBase: null, airports: new Map() });
    expect(filmsOf(strange).every(({ id }) => id !== "home")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildStory,
  codeOf,
  placeOf,
  storyFlights,
  type StoryInput,
  type StorySlide,
} from "../../../../flown/frontend/features/story";
import type {
  Airport,
  FilteredStatistics,
  PathInfo,
  PathSegment,
} from "../../../../flown/frontend/types";

const HALLE: Airport = {
  name: "EDAQ Halle-Oppin",
  lat: 51.55,
  lon: 11.94,
  code: "EDAQ",
  country: "DE",
};
const PORTOROZ: Airport = {
  name: "LJPZ Portorož",
  lat: 45.47,
  lon: 13.61,
  code: "LJPZ",
  country: "SI",
};
const STRIP: Airport = { name: "Grass strip", lat: 51.9, lon: 12.4 };

/** A flight along a line from `from` to `to`, a segment per step */
function leg(
  id: number,
  from: Airport,
  to: Airport,
  fields: Partial<PathSegment> = {},
  steps = 4,
): PathSegment[] {
  const at = (step: number): [number, number] => [
    from.lat + ((to.lat - from.lat) * step) / steps,
    from.lon + ((to.lon - from.lon) * step) / steps,
  ];
  return Array.from({ length: steps }, (_, step) => ({
    path_id: id,
    coords: [at(step), at(step + 1)],
    altitude_ft: 1000 * (step + 1),
    groundspeed_knots: 100,
    ...fields,
  }));
}

/** The segments with the times of a flight from `start` to `end` */
const timed = (
  segments: PathSegment[],
  start: number,
  end: number,
): PathSegment[] =>
  segments.map((segment, index) => ({
    ...segment,
    time: start + ((end - start) * index) / segments.length,
    end_time: start + ((end - start) * (index + 1)) / segments.length,
  }));

function statsOf(fields: Partial<FilteredStatistics> = {}): FilteredStatistics {
  return {
    total_points: 100,
    num_paths: 2,
    num_airports: 2,
    airport_names: [HALLE.name, PORTOROZ.name],
    num_aircraft: 1,
    aircraft_list: [],
    total_distance_km: 846,
    total_distance_nm: 456.8,
    ...fields,
  };
}

const PATHS: PathInfo[] = [
  {
    id: 1,
    start_airport: HALLE.name,
    end_airport: PORTOROZ.name,
    end_time: 3 * 3600 + 5 * 60,
    max_altitude_ft: 9500,
  },
  {
    id: 2,
    start_airport: HALLE.name,
    end_airport: HALLE.name,
    end_time: 1800,
    max_altitude_ft: 2500,
  },
];

function inputOf(fields: Partial<StoryInput> = {}): StoryInput {
  return {
    year: "2026",
    aircraft: "all",
    stats: statsOf(),
    fleet: [],
    paths: PATHS,
    segments: [...leg(1, HALLE, PORTOROZ), ...leg(2, HALLE, STRIP)],
    airports: new Map(
      [HALLE, PORTOROZ, STRIP].map((airport) => [airport.name, airport]),
    ),
    homeBase: HALLE.name,
    newAreaKm2: null,
    ...fields,
  };
}

function slideOf(input: StoryInput, id: StorySlide["id"]): StorySlide {
  const slide = buildStory(input).slides.find((slide) => slide.id === id);
  if (!slide) throw new Error(`no ${id} slide`);
  return slide;
}

describe("placeOf and codeOf", () => {
  it("names an airport without its code, and by its code", () => {
    expect(placeOf(HALLE)).toBe("Halle-Oppin");
    expect(codeOf(HALLE)).toBe("EDAQ");
  });

  it("names an airport without a code by its name both ways", () => {
    expect(placeOf(STRIP)).toBe("Grass strip");
    expect(codeOf(STRIP)).toBe("Grass strip");
  });
});

describe("storyFlights", () => {
  it("has a fix per segment and one for the end of the flight", () => {
    const [flight] = storyFlights(
      [PATHS[0]!],
      leg(1, HALLE, PORTOROZ, { ground_ft: 300 }),
    );

    expect(flight?.lat).toHaveLength(5);
    expect(flight?.lat[0]).toBe(HALLE.lat);
    expect(flight?.lon.at(-1)).toBeCloseTo(PORTOROZ.lon, 10);
    // Each segment's altitude is that of its end
    expect(flight?.alt).toEqual([1000, 1000, 2000, 3000, 4000]);
    expect(flight?.ground).toEqual([300, 300, 300, 300, 300]);
    // Halle to Portorož along the great circle
    expect(flight?.km).toBeGreaterThan(680);
    expect(flight?.km).toBeLessThan(700);
  });

  it("ends each flight where it ended, not where the next began", () => {
    const flights = storyFlights(PATHS, [
      ...leg(1, HALLE, PORTOROZ),
      ...leg(2, HALLE, STRIP),
    ]);

    expect(flights.map((flight) => flight.info.id)).toEqual([1, 2]);
    expect(flights[0]?.lat.at(-1)).toBeCloseTo(PORTOROZ.lat, 10);
    expect(flights[1]?.lat[0]).toBe(HALLE.lat);
    expect(flights[1]?.lat.at(-1)).toBeCloseTo(STRIP.lat, 10);
  });

  it("has under each fix the ground its segment before ended over", () => {
    // A segment knows the ground under its end
    const segments = leg(1, HALLE, PORTOROZ).map((segment, index) => ({
      ...segment,
      ground_ft: 100 * (index + 1),
    }));

    const [flight] = storyFlights([PATHS[0]!], segments);

    // The first fix, which no segment ends at, has its own segment's
    expect(flight?.ground).toEqual([100, 100, 200, 300, 400]);
  });

  it("keeps the ground only of a flight that has it under every fix", () => {
    const segments = leg(1, HALLE, PORTOROZ, { ground_ft: 300 });
    delete segments[2]!.ground_ft;

    const [flight] = storyFlights([PATHS[0]!], segments);

    expect(flight?.ground).toBeNull();
    expect(flight?.alt).toHaveLength(5);
  });

  it("leaves out the segments of other flights and flights without any", () => {
    const flights = storyFlights(
      [PATHS[1]!, { id: 7 }],
      [...leg(1, HALLE, PORTOROZ), ...leg(2, HALLE, STRIP)],
    );

    expect(flights.map((flight) => flight.info.id)).toEqual([2]);
    expect(flights[0]?.lat).toHaveLength(5);
  });

  it("has no flights of nothing", () => {
    expect(storyFlights([], [])).toEqual([]);
    expect(storyFlights(PATHS, [])).toEqual([]);
  });
});

describe("buildStory", () => {
  it("draws from the flights, the airports and the home base", () => {
    const story = buildStory(inputOf());

    expect(story.period).toBe("2026");
    expect(story.flights).toHaveLength(2);
    expect(story.airports).toEqual([HALLE, PORTOROZ]);
    expect(story.home).toBe(HALLE);
    expect(story.countries).toEqual(["DE", "SI"]);
    expect(story.origin).toEqual([HALLE.lat, HALLE.lon]);
    expect(story.km).toBe(846);
    expect(story.highest?.info.id).toBe(1);
    expect(story.maxAltitudeFt).toBe(0);
  });

  it("takes the highest flight by its fixes, whatever the flights say", () => {
    // Neither says how high it went; the second went higher
    const story = buildStory(
      inputOf({
        paths: PATHS.map(({ id }) => ({ id })),
        segments: [
          ...leg(1, HALLE, PORTOROZ),
          ...leg(2, HALLE, STRIP, { altitude_ft: 7500 }),
        ],
      }),
    );

    expect(story.highest?.info.id).toBe(2);
  });

  it("names the home base's country first, and each country once", () => {
    const story = buildStory(
      inputOf({
        stats: statsOf({
          airport_names: [PORTOROZ.name, HALLE.name, STRIP.name, "Unknown"],
        }),
      }),
    );

    expect(story.countries).toEqual(["DE", "SI"]);
    // An airport the site has no place for is not on the map
    expect(story.airports).toEqual([PORTOROZ, HALLE, STRIP]);
  });

  describe("cover", () => {
    it("has the year, the flights, the hours and the types flown", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({
            num_paths: 44,
            total_flight_time_seconds: 59 * 3600 + 1800,
          }),
          fleet: [
            { registration: "D-EAAA", type: "DA20", flights: 3 },
            { registration: "D-EBBB", type: "C182", flights: 30 },
            { registration: "D-ECCC", type: "C182", flights: 2 },
            { registration: "D-EDDD", model: "Aquila A210", flights: 1 },
            { registration: "D-EEEE", flights: 9 },
          ],
        }),
        "cover",
      );

      expect(slide).toEqual({
        id: "cover",
        label: "Year in Flight",
        figure: "2026",
        unit: "44 flights, 59 hours",
        notes: ["Flown in the C182, DA20 and Aquila A210."],
      });
    });

    it("is of all years, and of one aircraft, where the selection is", () => {
      const slide = slideOf(
        inputOf({
          year: "all",
          aircraft: "D-EAAA",
          stats: statsOf({ num_paths: 1, total_flight_time_seconds: 3600 }),
          fleet: [
            { registration: "D-EBBB", type: "C182", flights: 30 },
            { registration: "D-EAAA", type: "DA20", flights: 3 },
          ],
        }),
        "cover",
      );

      expect(slide.label).toBe("Flight History · D-EAAA");
      expect(slide.figure).toBe("All years");
      expect(slide.unit).toBe("1 flight, 1 hour");
      expect(slide.notes).toEqual(["Flown in the DA20."]);
    });

    it("counts the types past the fourth instead of naming them", () => {
      const fleet = ["A", "B", "C", "D", "E", "F", "G"].map((type, index) => ({
        registration: "D-" + type,
        type,
        flights: 10 - index,
      }));

      expect(slideOf(inputOf({ fleet }), "cover").notes).toEqual([
        "Flown in the A, B, C, D and 3 more types.",
      ]);
      expect(
        slideOf(inputOf({ fleet: fleet.slice(0, 5) }), "cover").notes,
      ).toEqual(["Flown in the A, B, C, D and E."]);
      expect(
        slideOf(inputOf({ fleet: fleet.slice(0, 2) }), "cover").notes,
      ).toEqual(["Flown in the A and B."]);
    });

    it("says how fast they went, in the same sentence", () => {
      const stats = statsOf({ max_groundspeed_knots: 171.6 });
      const fleet = [{ registration: "D-EAAA", type: "DA20", flights: 3 }];

      expect(slideOf(inputOf({ stats, fleet }), "cover").notes).toEqual([
        "Flown in the DA20, at up to 172\u00a0kt (319\u00a0km/h) over the ground.",
      ]);
      expect(slideOf(inputOf({ stats }), "cover").notes).toEqual([
        "At up to 172\u00a0kt (319\u00a0km/h) over the ground.",
      ]);
    });

    it("counts no hours beside flights that have none", () => {
      const unitOf = (timed_paths: number): string =>
        slideOf(
          inputOf({
            stats: statsOf({ timed_paths, total_flight_time_seconds: 7200 }),
          }),
          "cover",
        ).unit;

      expect(unitOf(2)).toBe("2 flights, 2 hours");
      expect(unitOf(1)).toBe("2 flights");
    });

    it("says nothing of hours, types or a speed it does not know", () => {
      const slide = slideOf(
        inputOf({ stats: statsOf({ total_flight_time_seconds: 1800 }) }),
        "cover",
      );

      expect(slide.unit).toBe("2 flights");
      expect(slide.notes).toEqual([]);
    });
  });

  describe("distance", () => {
    it("reaches from the home base to the city that far away", () => {
      const story = buildStory(inputOf());
      const slide = story.slides.find((slide) => slide.id === "distance");

      expect(story.city?.name).toBe("London");
      // In both units, and by the city alone: not by the share of the way
      // around the Earth as well
      expect(slide).toEqual({
        id: "distance",
        label: "Distance",
        figure: "457",
        unit: "nautical miles · 846 km",
        notes: ["About as far as Halle-Oppin to London."],
      });
    });

    it("has one nautical mile in the singular", () => {
      const slide = slideOf(
        inputOf({ stats: statsOf({ total_distance_km: 1.9 }) }),
        "distance",
      );

      expect(slide.figure).toBe("1");
      expect(slide.unit).toBe("nautical mile · 2 km");
    });

    it("says how far around the Earth it is where no city is that far", () => {
      const of = (km: number): StorySlide =>
        slideOf(
          inputOf({ stats: statsOf({ total_distance_km: km }) }),
          "distance",
        );

      expect(buildStory(inputOf()).city).not.toBeNull();
      expect(of(14566).notes).toEqual(["36% of the way around the Earth."]);
      expect(of(60000).notes).toEqual(["1.5 times around the Earth."]);
      // Not of a share that rounds to nothing
      expect(of(150).notes).toEqual([]);
      for (const km of [150, 14566, 60000]) {
        expect(of(km).caption).toBe("As one line over the globe, heading east");
      }
    });

    it("measures from the first take-off without a home base", () => {
      const story = buildStory(inputOf({ homeBase: null }));
      const slide = story.slides.find((slide) => slide.id === "distance");

      expect(story.home).toBeNull();
      expect(story.origin).toEqual([HALLE.lat, HALLE.lon]);
      expect(slide?.notes).toEqual([
        "About as far as the first take-off to London.",
      ]);
    });

    it("names the longest flight by where it went", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ longest_flight_nm: 371.26 }),
          // It stood for ten minutes with the logger on
          segments: [
            ...timed(leg(1, HALLE, PORTOROZ), 600, 3 * 3600 + 5 * 60),
            ...leg(2, HALLE, STRIP),
          ],
        }),
        "distance",
      );

      expect(slide.notes).toEqual([
        "About as far as Halle-Oppin to London.",
        "Longest flight: Halle-Oppin to Portorož, 371.3 NM in 2 h 55 min.",
      ]);
    });

    it("says of the longest flight that it came back", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ longest_flight_nm: 120 }),
          paths: [PATHS[1]!, { id: 1 }],
          segments: [
            ...timed(leg(2, HALLE, PORTOROZ), 0, 1800),
            ...leg(1, HALLE, STRIP),
          ],
        }),
        "distance",
      );

      expect(slide.notes[1]).toBe(
        "Longest flight: 120.0 NM, a round trip in 30 min.",
      );
    });

    it("leaves out the route and the time it does not know", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ longest_flight_nm: 371.26 }),
          paths: [
            { id: 1, start_airport: HALLE.name, end_airport: "Unknown" },
            PATHS[1]!,
          ],
        }),
        "distance",
      );

      expect(slide.notes[1]).toBe("Longest flight: 371.3 NM.");
    });

    it("has no longest of a single flight", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ num_paths: 1, longest_flight_nm: 50 }),
        }),
        "distance",
      );

      expect(slide.notes).toEqual(["About as far as Halle-Oppin to London."]);
    });

    it("keeps a name of several words in one piece", () => {
      const home: Airport = { ...HALLE, name: "EDAQ Halle Oppin" };
      const far: Airport = { ...PORTOROZ, name: "LJPZ Porto Rose" };
      const slide = slideOf(
        inputOf({
          // As far as Buenos Aires is from Halle
          stats: statsOf({
            total_distance_km: 11795,
            longest_flight_nm: 371.26,
          }),
          paths: [
            { id: 1, start_airport: home.name, end_airport: far.name },
            PATHS[1]!,
          ],
          airports: new Map([home, far].map((entry) => [entry.name, entry])),
          homeBase: home.name,
        }),
        "distance",
      );

      // No-break spaces, which no line ends at
      expect(slide.notes).toEqual([
        "About as far as Halle\u00a0Oppin to Buenos\u00a0Aires.",
        "Longest flight: Halle\u00a0Oppin to Porto\u00a0Rose, 371.3 NM.",
      ]);
    });

    it("is left out without a distance or a place to measure from", () => {
      const ids = (input: StoryInput): string[] =>
        buildStory(input).slides.map((slide) => slide.id);

      expect(
        ids(inputOf({ stats: statsOf({ total_distance_km: 0 }) })),
      ).not.toContain("distance");
      const nowhere = buildStory(inputOf({ homeBase: null, segments: [] }));
      expect(nowhere.origin).toBeNull();
      expect(nowhere.highest).toBeNull();
      expect(nowhere.slides.map((slide) => slide.id)).toEqual(["cover"]);
    });
  });

  describe("destinations", () => {
    it("counts airports and countries, and sizes the new ground", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ longest_flight_nm: 371.26 }),
          newAreaKm2: 20000,
        }),
        "destinations",
      );

      expect(slide).toEqual({
        id: "destinations",
        label: "Destinations",
        figure: "2",
        unit: "airports in 2 countries",
        notes: ["20,000 km² of new ground, the size of Slovenia."],
      });
    });

    it("gives the new ground alone where no place is the size of it", () => {
      const of = (newAreaKm2: number): string[] =>
        slideOf(inputOf({ newAreaKm2 }), "destinations").notes;

      expect(of(5000)).toEqual(["5,000 km² of new ground."]);
      expect(of(1600)).toEqual([
        "1,600 km² of new ground, the size of Greater\u00a0London.",
      ]);
    });

    it("counts no countries where there is one, and has no note without new ground", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({ airport_names: [HALLE.name, STRIP.name] }),
        }),
        "destinations",
      );

      expect(slide.figure).toBe("2");
      expect(slide.unit).toBe("airports");
      expect(slide.notes).toEqual([]);
    });

    it("is left out where every flight came back to the one airport", () => {
      const story = buildStory(
        inputOf({
          stats: statsOf({ num_paths: 1, airport_names: [HALLE.name] }),
        }),
      );

      expect(story.slides.map((slide) => slide.id)).not.toContain(
        "destinations",
      );
    });

    it("is left out without a home base or an airport on the map", () => {
      const ids = (input: StoryInput): string[] =>
        buildStory(input).slides.map((slide) => slide.id);

      expect(ids(inputOf({ homeBase: null }))).not.toContain("destinations");
      expect(ids(inputOf({ homeBase: "Unknown" }))).not.toContain(
        "destinations",
      );
      expect(
        ids(inputOf({ stats: statsOf({ airport_names: [] }) })),
      ).not.toContain("destinations");
    });
  });

  describe("climb", () => {
    it("is in Everests once it is more than one", () => {
      const story = buildStory(
        inputOf({
          stats: statsOf({
            total_altitude_gain_ft: 185000.4,
            max_groundspeed_knots: 171.6,
            max_altitude_ft: 9499.6,
          }),
        }),
      );

      expect(story.maxAltitudeFt).toBe(9500);
      // The speed is the cover's: it is no part of the climb
      expect(story.slides.find((slide) => slide.id === "climb")).toEqual({
        id: "climb",
        label: "Climb",
        figure: "6.4×",
        unit: "the height of Mount Everest",
        notes: ["185,000 ft climbed in 2026."],
      });
    });

    it("is in feet below that, of all years where the story is", () => {
      const slide = slideOf(
        inputOf({
          year: "all",
          stats: statsOf({ total_altitude_gain_ft: 12000 }),
        }),
        "climb",
      );

      expect(slide).toEqual({
        id: "climb",
        label: "Climb",
        figure: "12,000",
        unit: "feet climbed in total",
        notes: [],
      });
    });

    it("is left out without a climb", () => {
      const ids = buildStory(inputOf()).slides.map((slide) => slide.id);

      expect(ids).toEqual(["cover", "distance", "destinations"]);
    });
  });

  describe("landings", () => {
    const totals = {
      landings: 40,
      touchAndGoes: 12,
      goArounds: 1,
      mostTouchAndGoes: 6,
    };

    it("counts every touchdown, with the favourite runway at home", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({
            landings: {
              ...totals,
              busiestRunway: { airport: "EDAQ", runway: "29", share: 0.714 },
            },
          }),
        }),
        "landings",
      );

      expect(slide).toEqual({
        id: "landings",
        label: "Landings",
        figure: "52",
        unit: "times back on the ground",
        notes: ["12 touch-and-goes and 1 go-around."],
        caption: "Halle-Oppin, with 71% of its landings on runway 29",
      });
    });

    it("names a favourite runway elsewhere in a note", () => {
      const at = (airport: string): StorySlide =>
        slideOf(
          inputOf({
            stats: statsOf({
              landings: {
                ...totals,
                touchAndGoes: 1,
                goArounds: 0,
                busiestRunway: { airport, runway: "15", share: 0.6 },
              },
            }),
          }),
          "landings",
        );

      expect(at("LJPZ").notes).toEqual([
        "1 touch-and-go.",
        "Favourite runway: 15 at Portorož.",
      ]);
      expect(at("LJPZ").caption).toBe("Every circuit at Halle-Oppin");
      // A field that is not among the selection's airports, by its code
      expect(at("EDDP").notes[1]).toBe("Favourite runway: 15 at EDDP.");
    });

    it("says nothing of the only runway, nor of what did not happen", () => {
      const slide = slideOf(
        inputOf({
          stats: statsOf({
            landings: {
              landings: 1,
              touchAndGoes: 0,
              goArounds: 0,
              mostTouchAndGoes: 0,
              busiestRunway: { airport: "EDAQ", runway: "29", share: 0.999 },
            },
          }),
        }),
        "landings",
      );

      expect(slide.figure).toBe("1");
      expect(slide.unit).toBe("time back on the ground");
      expect(slide.notes).toEqual([]);
      expect(slide.caption).toBe("Every circuit at Halle-Oppin");
    });

    it("is left out without a touchdown or a home base", () => {
      const ids = (input: StoryInput): string[] =>
        buildStory(input).slides.map((slide) => slide.id);
      const none = { ...totals, landings: 0, touchAndGoes: 0 };

      expect(
        ids(inputOf({ stats: statsOf({ landings: none }) })),
      ).not.toContain("landings");
      expect(
        ids(inputOf({ homeBase: null, stats: statsOf({ landings: totals }) })),
      ).not.toContain("landings");
    });
  });
});

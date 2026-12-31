/**
 * The story of Wrapped: what each of its slides says, and of which flights.
 *
 * A story is Wrapped as a handful of pictures in the format of a phone's
 * stories (ui/storyArt.ts draws them, ui/storyViewer.ts shows and shares
 * them). They are for people who were not on board, so there are five at
 * most, each of one figure anybody can place, with the unit under it and a
 * note or two; here is which of them a selection has anything to say on,
 * and their words. A fact is said once, on the slide of its subject, and
 * in one way: the distance by the city it reaches or by its share of the
 * way around the Earth, not by both. Like the facts of the dialog they
 * speak of the flights and not to a pilot, and never of when a flight was
 * (see features/wrapped.ts).
 *
 * The statistics are the dialog's own (calculations/panelStats.ts), so a
 * slide never disagrees with the card it came from. What only the slides
 * say is worked out here: how far the distance would reach from the home
 * base, what the new ground is the size of, and the flight that went
 * highest.
 */
import type {
  AircraftAggregate,
  Airport,
  FilteredStatistics,
  PathInfo,
  PathSegment,
} from "../types";
import { computeFlightTotals } from "../calculations/flightTotals";
import { NAUTICAL_MILES_TO_KM } from "../utils/constants";
import { formatNumber } from "../utils/formatters";
import {
  calculateDistance,
  EARTH_CIRCUMFERENCE_M,
  type Coordinate,
} from "../utils/geometry";
import {
  formatFlightTime,
  splitAirportName,
  wholeHours,
} from "../utils/statsFormat";

/** Height of Mount Everest in feet, as the dialog's fact of the climb has it */
const EVEREST_FT = 29029;

/** How far off a city may be of the distance it stands for */
const CITY_TOLERANCE = 0.04;

/** How far off a place may be of the area it stands for */
const AREA_TOLERANCE = 0.1;

/** How many types of aircraft the cover names before it counts the rest */
const TYPES_NAMED = 5;

/**
 * Cities the year's distance may reach from the home base, spread over the
 * globe so that most distances have one near them: name, latitude and
 * longitude
 */
const CITIES: readonly (readonly [string, number, number])[] = [
  ["Reykjavik", 64.1, -21.9],
  ["London", 51.5, -0.1],
  ["Lisbon", 38.7, -9.1],
  ["Rome", 41.9, 12.5],
  ["Athens", 38, 23.7],
  ["Istanbul", 41, 29],
  ["Moscow", 55.8, 37.6],
  ["Cairo", 30, 31.2],
  ["Dubai", 25.3, 55.3],
  ["Lagos", 6.5, 3.4],
  ["Nairobi", -1.3, 36.8],
  ["Johannesburg", -26.2, 28],
  ["Cape Town", -33.9, 18.4],
  ["Mumbai", 19.1, 72.9],
  ["Delhi", 28.6, 77.2],
  ["Bangkok", 13.8, 100.5],
  ["Singapore", 1.35, 103.8],
  ["Jakarta", -6.2, 106.8],
  ["Hong Kong", 22.3, 114.2],
  ["Beijing", 39.9, 116.4],
  ["Tokyo", 35.7, 139.7],
  ["Perth", -31.95, 115.9],
  ["Sydney", -33.9, 151.2],
  ["Auckland", -36.8, 174.8],
  ["Honolulu", 21.3, -157.9],
  ["Anchorage", 61.2, -149.9],
  ["Vancouver", 49.3, -123.1],
  ["Los Angeles", 34.1, -118.2],
  ["Mexico City", 19.4, -99.1],
  ["Chicago", 41.9, -87.6],
  ["New York", 40.7, -74],
  ["Miami", 25.8, -80.2],
  ["Bogotá", 4.7, -74.1],
  ["Lima", -12, -77],
  ["Rio de Janeiro", -22.9, -43.2],
  ["Buenos Aires", -34.6, -58.4],
  ["Santiago", -33.4, -70.7],
];

/** Places a new airspace may be the size of, in square kilometres */
const AREAS: readonly (readonly [string, number])[] = [
  ["Liechtenstein", 160],
  ["Malta", 316],
  ["Berlin", 892],
  ["Greater London", 1572],
  ["Luxembourg", 2586],
  ["Mallorca", 3640],
  ["Cyprus", 9251],
  ["Jamaica", 10991],
  ["Montenegro", 13812],
  ["Slovenia", 20273],
  ["Belgium", 30528],
  ["Switzerland", 41285],
  ["Ireland", 70273],
  ["Austria", 83879],
  ["Iceland", 103000],
  ["Greece", 131957],
  ["Italy", 301340],
  ["Germany", 357592],
];

/** One flight as the slides draw it, a value per fix */
export interface StoryFlight {
  info: PathInfo;
  lat: number[];
  lon: number[];
  /** Feet above sea level */
  alt: number[];
  /** Feet of the ground under the fix, where the build knows all of them */
  ground: number[] | null;
  /** Length of the track in kilometres */
  km: number;
}

/** A slide by what it shows; the artwork goes by the same name */
export type SlideId =
  "cover" | "distance" | "destinations" | "climb" | "landings";

/** The words of one slide */
export interface StorySlide {
  id: SlideId;
  /** Over the figure, in capitals */
  label: string;
  figure: string;
  unit: string;
  notes: string[];
  /** Under the artwork: what it shows */
  caption?: string;
}

/** What the dialog knows of the selection the story is of */
export interface StoryInput {
  /** The selected year, or "all" */
  year: string;
  /** The selected aircraft, or "all" */
  aircraft: string;
  stats: FilteredStatistics;
  /** The aircraft with their models (YearStats.aircraft_list) */
  fleet: readonly AircraftAggregate[];
  /** The flights of the selection and their segments, in dataset order */
  paths: readonly PathInfo[];
  segments: readonly PathSegment[];
  /** The site's airports by name */
  airports: ReadonlyMap<string, Airport>;
  /** Name of the home base */
  homeBase: string | null;
  /** The ground new in the year, where the dialog knows it */
  newAreaKm2: number | null;
}

/** A story: its slides, and what their artwork is drawn from */
export interface Story {
  /** "2026", or "All years" */
  period: string;
  slides: StorySlide[];
  flights: StoryFlight[];
  /** The airports of the selection that have a place on the map */
  airports: Airport[];
  home: Airport | null;
  /** The codes of the airports' countries, the home base's first */
  countries: string[];
  /** Where the distance is measured from: the home base, or the first fix */
  origin: Coordinate | null;
  /** The city the distance would reach from there, if one is that far */
  city: { name: string; at: Coordinate } | null;
  km: number;
  highest: StoryFlight | null;
  maxAltitudeFt: number;
}

/** "1 flight", "12 flights", "44,143 points" */
function count(n: number, one: string, many = one + "s"): string {
  return formatNumber(n) + " " + (n === 1 ? one : many);
}

/** "a", "a and b", "a, b and c" */
function listed(parts: string[]): string {
  const last = parts.at(-1) ?? "";
  return parts.length < 2
    ? last
    : parts.slice(0, -1).join(", ") + " and " + last;
}

/** The name of an airport without its code: "Halle-Oppin" */
export function placeOf(airport: Airport): string {
  return splitAirportName(airport.name, airport.code).name;
}

/**
 * A name as a note has it: in one piece, so a line never ends within
 * "Buenos Aires", nor between a figure and its unit
 */
const whole = (name: string): string => name.replaceAll(" ", "\u00a0");

/** The unit of `nm` nautical miles as a slide writes them, in whole ones */
export function nauticalMiles(nm: number): string {
  return Math.round(nm) === 1 ? "nautical mile" : "nautical miles";
}

/** The code of an airport, or its name where it has none */
export function codeOf(airport: Airport): string {
  return airport.code ?? placeOf(airport);
}

/**
 * The flights of `segments`, a fix per segment and one for the end of the
 * last. A flight keeps the ground under it only where every fix has it, as
 * the profile of a flight does (see groundProfileFt). A segment knows the
 * altitude and the ground of its end, so a fix has those of the segment
 * before, and the first, which no segment ends at, its own.
 */
export function storyFlights(
  paths: readonly PathInfo[],
  segments: readonly PathSegment[],
): StoryFlight[] {
  const flights = new Map<number, StoryFlight>();
  for (const info of paths) {
    flights.set(info.id, {
      info,
      lat: [],
      lon: [],
      alt: [],
      ground: [],
      km: 0,
    });
  }
  const push = (
    flight: StoryFlight,
    [lat, lon]: Coordinate,
    segment: PathSegment,
  ): void => {
    const last = flight.lat.length - 1;
    if (last >= 0) {
      flight.km += calculateDistance(
        [flight.lat[last] ?? lat, flight.lon[last] ?? lon],
        [lat, lon],
      );
    }
    flight.lat.push(lat);
    flight.lon.push(lon);
    flight.alt.push(segment.altitude_ft);
    if (segment.ground_ft === undefined) flight.ground = null;
    else flight.ground?.push(segment.ground_ft);
  };
  let previous: PathSegment | undefined;
  for (const segment of segments) {
    const flight = flights.get(segment.path_id);
    if (!flight) continue;
    // The end of the flight before, which no segment starts at
    if (previous && previous.path_id !== segment.path_id) {
      const before = flights.get(previous.path_id);
      if (before) push(before, previous.coords[1], previous);
    }
    push(flight, segment.coords[0], segment);
    previous = segment;
  }
  const lastFlight = previous && flights.get(previous.path_id);
  if (previous && lastFlight) push(lastFlight, previous.coords[1], previous);
  for (const { alt, ground } of flights.values()) {
    // Collected a fix early (see above): the last has its own twice
    for (const values of [alt, ground]) {
      if (!values?.length) continue;
      values.pop();
      values.unshift(values[0] ?? 0);
    }
  }
  return [...flights.values()].filter((flight) => flight.lat.length > 1);
}

/** The entry of `table` nearest `value`, if it is within `tolerance` of it */
function nearest<T>(
  table: readonly T[],
  value: number,
  of: (entry: T) => number,
  tolerance: number,
): T | null {
  let best: T | null = null;
  for (const entry of table) {
    if (!best || Math.abs(of(entry) - value) < Math.abs(of(best) - value)) {
      best = entry;
    }
  }
  return best && Math.abs(of(best) - value) <= value * tolerance ? best : null;
}

/** How far around the Earth a distance is, if that is anything to speak of */
function aroundTheEarth(km: number): string | null {
  const share = (km * 1000) / EARTH_CIRCUMFERENCE_M;
  if (share >= 1) return `${share.toFixed(1)} times around the Earth.`;
  const percent = Math.round(share * 100);
  return percent ? `${percent}% of the way around the Earth.` : null;
}

/** Build the story of a selection: its slides, and what they are drawn from */
export function buildStory(input: StoryInput): Story {
  const { stats, year } = input;
  const all = year === "all";
  const period = all ? "All years" : year;
  const inPeriod = all ? "in total" : "in " + year;
  const flights = storyFlights(input.paths, input.segments);
  const airports = stats.airport_names.flatMap((name) => {
    const airport = input.airports.get(name);
    return airport ? [airport] : [];
  });
  const home = (input.homeBase && input.airports.get(input.homeBase)) || null;
  const countries = [
    ...new Set(
      [home, ...airports].flatMap((airport) =>
        airport?.country ? [airport.country] : [],
      ),
    ),
  ];
  const first = flights[0];
  const origin: Coordinate | null = home
    ? [home.lat, home.lon]
    : first
      ? [first.lat[0] ?? 0, first.lon[0] ?? 0]
      : null;
  const km = stats.total_distance_km;
  const nm = km / NAUTICAL_MILES_TO_KM;
  const cityEntry = origin
    ? nearest(
        CITIES,
        km,
        ([, lat, lon]) => calculateDistance(origin, [lat, lon]),
        CITY_TOLERANCE,
      )
    : null;
  const city = cityEntry
    ? { name: cityEntry[0], at: [cityEntry[1], cityEntry[2]] as Coordinate }
    : null;
  const byLength = (a: StoryFlight, b: StoryFlight): StoryFlight =>
    b.km > a.km ? b : a;
  const longest = first ? flights.reduce(byLength) : null;
  // By the fixes the chart of it is drawn from: not every flight says how
  // high it went (PathInfo.max_altitude_ft)
  let highest: StoryFlight | null = null;
  let top = -Infinity;
  for (const flight of flights) {
    for (const feet of flight.alt) {
      if (feet > top) {
        top = feet;
        highest = flight;
      }
    }
  }
  const seconds = stats.total_flight_time_seconds ?? 0;
  const maxKnots = Math.round(stats.max_groundspeed_knots ?? 0);
  const maxAltitudeFt = Math.round(stats.max_altitude_ft ?? 0);
  const climbFt = Math.round(stats.total_altitude_gain_ft ?? 0);
  const landings = stats.landings;
  const touchdowns = landings ? landings.landings + landings.touchAndGoes : 0;
  const homePlace = home ? whole(placeOf(home)) : "";
  // By their designators, which a line has room for. Two aircraft of one
  // type are named once, and a story of one aircraft has no other's.
  const types = [
    ...new Set(
      input.fleet
        .filter(
          ({ registration }) =>
            input.aircraft === "all" || registration === input.aircraft,
        )
        .sort((a, b) => b.flights - a.flights)
        .flatMap((aircraft) => aircraft.type ?? aircraft.model ?? []),
    ),
  ];
  const named =
    types.length > TYPES_NAMED
      ? [
          ...types.slice(0, TYPES_NAMED - 1),
          `${types.length - TYPES_NAMED + 1} more types`,
        ]
      : types;

  const slides: StorySlide[] = [];
  // Beside a count of all the flights, not the hours of some of them
  const hours =
    (stats.timed_paths ?? stats.num_paths) < stats.num_paths
      ? 0
      : wholeHours(seconds);
  // What was flown and how fast it went, in one sentence where both are
  // known. Over the ground: the wind had its part in it.
  const speed = maxKnots
    ? `up to ${whole(`${formatNumber(maxKnots)} kt`)} ${whole(`(${formatNumber(maxKnots * NAUTICAL_MILES_TO_KM)} km/h)`)} over the ground`
    : "";
  const flownIn = named.length ? `Flown in the ${listed(named)}` : "";
  slides.push({
    id: "cover",
    label:
      (all ? "Flight History" : "Year in Flight") +
      (input.aircraft === "all" ? "" : " · " + input.aircraft),
    figure: period,
    unit: [
      count(stats.num_paths, "flight"),
      ...(hours ? [count(hours, "hour")] : []),
    ].join(", "),
    notes:
      flownIn && speed
        ? [`${flownIn}, at ${speed}.`]
        : flownIn
          ? [flownIn + "."]
          : speed
            ? [`At ${speed}.`]
            : [],
  });

  if (km > 0 && origin) {
    // The longest flight is the one of the most kilometres, in its own
    // words: where it went, or that it came back to where it began
    // The time is the one of the flight list: end_time also counts how long
    // the airplane stood before it moved
    const longestSeconds =
      longest &&
      computeFlightTotals(
        input.segments.filter(({ path_id: id }) => id === longest.info.id),
      ).get(longest.info.id)?.seconds;
    const longestTime = longestSeconds
      ? " in " + formatFlightTime(longestSeconds)
      : "";
    const longestNm = formatNumber(stats.longest_flight_nm ?? 0, 1) + " nm";
    const from = input.airports.get(longest?.info.start_airport ?? "");
    const to = input.airports.get(longest?.info.end_airport ?? "");
    const longestFlight =
      from && from === to
        ? longestNm + ", a round trip"
        : (from && to
            ? `${whole(placeOf(from))} to ${whole(placeOf(to))}, `
            : "") + longestNm;
    // How far that is, once: by the city the globe shows it reaches, or by
    // the share of the way around the Earth where no city is that far
    const reach = city
      ? `About as far as ${homePlace || "the first take-off"} to ${whole(city.name)}.`
      : aroundTheEarth(km);
    slides.push({
      id: "distance",
      label: "Distance",
      figure: formatNumber(nm),
      // In the unit of the air and in the one everybody knows
      unit: `${nauticalMiles(nm)} · ${formatNumber(km)} km`,
      notes: [
        ...(reach ? [reach] : []),
        ...(stats.num_paths > 1 && stats.longest_flight_nm
          ? [`Longest flight: ${longestFlight}${longestTime}.`]
          : []),
      ],
      // The city says where the line goes; without one it needs the words
      ...(city ? {} : { caption: "As one line over the globe, heading east" }),
    });
  }

  // One airport is no destination: the flights all came back to it
  if (home && airports.length > 1) {
    const place =
      input.newAreaKm2 &&
      nearest(AREAS, input.newAreaKm2, ([, area]) => area, AREA_TOLERANCE);
    slides.push({
      id: "destinations",
      label: "Destinations",
      figure: formatNumber(airports.length),
      unit:
        (airports.length === 1 ? "airport" : "airports") +
        (countries.length > 1 ? ` in ${countries.length} countries` : ""),
      notes: input.newAreaKm2
        ? [
            `${formatNumber(input.newAreaKm2)} km² of new ground${place ? ", the size of " + whole(place[0]) : ""}.`,
          ]
        : [],
    });
  }

  if (climbFt > 0 && highest) {
    const everests = climbFt / EVEREST_FT;
    // The highest point is on the chart of the highest flight
    slides.push(
      everests > 1
        ? {
            id: "climb",
            label: "Climb",
            figure: everests.toFixed(1) + "×",
            unit: "the height of Mount Everest",
            notes: [`${formatNumber(climbFt)} ft climbed ${inPeriod}.`],
          }
        : {
            id: "climb",
            label: "Climb",
            figure: formatNumber(climbFt),
            unit: "feet climbed " + inPeriod,
            notes: [],
          },
    );
  }

  if (landings && touchdowns > 0 && home) {
    const busiest = landings.busiestRunway;
    // Not a share that rounds to 100%, which reads as the only runway there
    const favourite = busiest && busiest.share < 0.995 ? busiest : null;
    const atHome = favourite?.airport === home.code;
    const field =
      favourite &&
      airports.find((airport) => airport.code === favourite.airport);
    const others = [
      ...(landings.touchAndGoes
        ? [count(landings.touchAndGoes, "touch-and-go", "touch-and-goes")]
        : []),
      ...(landings.goArounds ? [count(landings.goArounds, "go-around")] : []),
    ];
    slides.push({
      id: "landings",
      label: "Landings",
      figure: formatNumber(touchdowns),
      unit: `${touchdowns === 1 ? "time" : "times"} back on the ground`,
      // The favourite runway once: under the circuits where they are its
      // airport's, and here where they are not
      notes: [
        ...(others.length ? [listed(others) + "."] : []),
        ...(favourite && !atHome
          ? [
              `Favourite runway: ${favourite.runway} at ${field ? whole(placeOf(field)) : favourite.airport}.`,
            ]
          : []),
      ],
      caption:
        favourite && atHome
          ? `${homePlace}, with ${Math.round(favourite.share * 100)}% of its landings on runway ${favourite.runway}`
          : `Every circuit at ${homePlace}`,
    });
  }

  return {
    period,
    slides,
    flights,
    airports,
    home,
    countries,
    origin,
    city,
    km,
    highest,
    maxAltitudeFt,
  };
}

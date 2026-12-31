import { describe, expect, it } from "vitest";
import {
  eastings,
  fieldTraffic,
  FILM_POINT,
  filmPlane,
  filmTracks,
  mapRow,
  smoothTrack,
  TRAFFIC_KM,
  type FilmFix,
} from "../../../../flown/frontend/calculations/filmTracks";
import { mercatorY } from "../../../../flown/frontend/utils/mercator";
import {
  flightOf,
  HOME,
  HOME_FT,
  LANDING,
  placeAt,
  ROUND,
  TAXI_IN,
  TAXI_OUT,
  wayIn,
  wayOut,
  type Fix,
} from "../../filmFixtures";

const AT: [number, number] = [HOME.lat, HOME.lon];
const plane = filmPlane(AT);

const tracksOf = (...flights: ReturnType<typeof flightOf>[]): FilmFix[][] => [
  ...filmTracks(
    flights.map(([first]) => ({ id: first!.path_id })),
    flights.flat(),
  ).values(),
];
const trafficOf = (...flights: Fix[][]) =>
  fieldTraffic(
    tracksOf(...flights.map((fixes, id) => flightOf(id, fixes))),
    AT,
  );
const kmOf = ({ lat, lng }: FilmFix): number =>
  Math.hypot(plane.x(lng), plane.y(lat));

describe("the flights of a film", () => {
  it("puts each on a clock of its own", () => {
    const tracks = filmTracks(
      [{ id: 1 }, { id: 2 }],
      [
        ...flightOf(1, [
          [0, 0, 0, 0],
          [1, 0, 500, 30],
          [3, 0, 900, 50],
        ]),
        ...flightOf(2, [
          [0, 0, 0, 0],
          [0, 2, 700, 40],
        ]),
      ],
    );
    expect([...tracks.keys()]).toEqual([1, 2]);
    const [first, second] = [...tracks.values()];
    expect(first!.map(({ s }) => Math.round(s))).toEqual([0, 30, 80]);
    expect(second!.map(({ s }) => Math.round(s))).toEqual([0, 40]);
    expect(first![2]).toMatchObject({ ft: HOME_FT + 900, groundFt: HOME_FT });
  });

  it("leaves out what was not asked for, and what has no clock", () => {
    const still = flightOf(2, ROUND, { groundspeed_knots: 0 });
    const tracks = filmTracks(
      [{ id: 2 }, { id: 3 }],
      [...flightOf(1, ROUND), ...still, ...flightOf(3, ROUND)],
    );
    expect([...tracks.keys()]).toEqual([3]);
  });
});

describe("the traffic at an airfield", () => {
  it("tells a departure, a round and an arrival apart", () => {
    const traffic = trafficOf(
      [...TAXI_OUT, ...wayOut(30)],
      [...TAXI_OUT, ...ROUND, ...ROUND, ...TAXI_IN],
      [...wayIn(30), ...LANDING, ...TAXI_IN],
    );
    expect(traffic).toMatchObject({ departures: 1, arrivals: 1 });
    expect(traffic.rounds).toHaveLength(2);
    expect(traffic.tracks).toHaveLength(4);
    expect(traffic.tracks).toEqual(expect.arrayContaining(traffic.rounds));
  });

  it("makes both of a flight that comes back", () => {
    const { departures, arrivals, rounds } = trafficOf([
      ...TAXI_OUT,
      ...wayOut(20),
      ...wayIn(20),
      ...LANDING,
    ]);
    expect([departures, arrivals, rounds.length]).toEqual([1, 1, 0]);
  });

  it("ends a departure and begins an arrival out there", () => {
    const [out, into] = trafficOf(
      [...TAXI_OUT, ...wayOut(40)],
      [...wayIn(40), ...LANDING],
    ).tracks as [FilmFix[], FilmFix[]];
    for (const fix of [out.at(-1)!, into[0]!]) {
      expect(kmOf(fix)).toBeGreaterThanOrEqual(TRAFFIC_KM);
      expect(kmOf(fix)).toBeLessThan(TRAFFIC_KM + 1.5);
    }
    expect(into[0]!.s).toBe(0);
  });

  it("follows one that stays near no longer than the others take", () => {
    // Two hours of circles 11 km out, the furthest at the end of them
    const airwork: Fix[] = Array.from({ length: 360 }, (_, step) => [
      11 + step / 1000 + Math.sin(step / 5),
      Math.cos(step / 5),
      2000,
      20,
    ]);
    const { tracks, departures, arrivals } = trafficOf([
      ...TAXI_OUT,
      ...wayOut(11),
      ...airwork,
      ...wayIn(11),
      ...LANDING,
    ]);
    expect([departures, arrivals]).toEqual([1, 1]);
    for (const track of tracks) expect(track.at(-1)!.s).toBeLessThan(1100);
  });

  it("does not take a flight high over the field for one from it", () => {
    const over: Fix[] = Array.from({ length: 41 }, (_, step) => [
      step - 20,
      0.2,
      3000,
      20,
    ]);
    const tracks = tracksOf(flightOf(1, over, {}));
    expect(fieldTraffic(tracks, AT, HOME_FT).tracks).toEqual([]);
    // Without either to know the ground by, its lowest is taken for it
    expect(fieldTraffic(tracks, AT).departures).toBe(1);
    // An altimeter may be off, and a flight that begins there was down
    const flight = tracksOf(
      flightOf(1, [...TAXI_OUT, ...ROUND, ...TAXI_IN], {}),
    );
    expect(fieldTraffic(flight, AT, HOME_FT - 900).rounds).toHaveLength(1);
  });

  it("keeps the taxiing, without the time it stood", () => {
    const [taxi] = trafficOf([...TAXI_OUT, ...wayOut(30)]).tracks;
    const stood: Fix[] = Array.from({ length: 60 }, () => [0.3, 0.3, 0, 5]);
    const [waited] = trafficOf([...TAXI_OUT, ...stood, ...wayOut(30)]).tracks;
    expect(kmOf(taxi![0]!)).toBeCloseTo(Math.hypot(0.2, 0.3), 1);
    // 500 m of it at 10 m/s, whatever it took
    const runway = taxi!.findIndex(({ knots }) => knots > 40);
    expect(taxi![runway - 1]!.s).toBeCloseTo(50, 0);
    expect(waited!.at(-1)!.s - taxi!.at(-1)!.s).toBeLessThan(30);
  });

  it("knows the ground by the lowest fix where the build knows none", () => {
    const flight = flightOf(1, [...TAXI_OUT, ...ROUND, ...TAXI_IN], {});
    expect(fieldTraffic(tracksOf(flight), AT).rounds).toHaveLength(1);
  });

  it("takes a round that never went low for none", () => {
    const high = ROUND.map(([x, y, , s]): Fix => [x, y, 2000, s]);
    expect(trafficOf(high).tracks).toEqual([]);
  });

  it("has nothing of a flight that never came near", () => {
    expect(trafficOf(ROUND.map(([x, y, z, s]) => [x + 50, y, z, s]))).toEqual({
      tracks: [],
      rounds: [],
      departures: 0,
      arrivals: 0,
    });
  });
});

describe("the plane of a film", () => {
  it("has its middle at home, east right and north up", () => {
    const [lat, lng] = placeAt(10, 5);
    expect(plane.x(HOME.lon)).toBe(0);
    expect(plane.y(HOME.lat)).toBe(0);
    expect(plane.x(lng)).toBeCloseTo(10, 0);
    expect(plane.y(lat)).toBeCloseTo(5, 0);
  });

  it("goes on over the antimeridian", () => {
    const fiji = filmPlane([-17, 179]);
    expect(fiji.x(-179)).toBeCloseTo((2 / 360) * fiji.world, 6);
  });

  it("goes on beyond its edge with a flight opposite home", () => {
    const { world } = plane;
    const fixes = (...lngs: number[]): FilmFix[] =>
      lngs.map((lng, s) => {
        return { lat: 0, lng, ft: 0, groundFt: 0, s, knots: 100 };
      });
    // From Fiji on over the antimeridian of HOME, and home: which is where
    // it is, and not a world away
    const lngs = [178, -175, -160, -100, -40, HOME.lon];
    const east = eastings(fixes(...lngs), plane);
    expect(east.at(-1)).toBeCloseTo(0, 6);
    expect(east[0]).toBeLessThan(-world / 2);
    east.slice(1).forEach((km, i) => {
      expect(Math.abs(km - east[i]!)).toBeLessThan(world / 4);
    });
    // And one that stays near is where the plane has it
    expect(eastings(fixes(11, 12, 13), plane)).toEqual(
      [11, 12, 13].map(plane.x),
    );
  });

  it("divides the map as the feature bundle does", () => {
    for (const lat of [-90, -60, 0, 51.55, 85, 90]) {
      expect(mapRow(lat)).toBeCloseTo(mercatorY(lat), 5);
    }
  });
});

describe("a flight that only climbs over the field", () => {
  it("goes nowhere, and is no traffic", () => {
    // Its one low fix is the furthest from the middle it gets
    const { tracks, departures } = trafficOf([
      [1.2, 0, 100, 0],
      [0.5, 0, 2000, 60],
      [0.3, 0, 4000, 60],
      [0.1, 0, 6000, 60],
    ]);
    expect(tracks.every((track) => track.length > 1)).toBe(true);
    expect(departures).toBe(tracks.length);
  });
});

describe("a smoothed track", () => {
  const [track] = tracksOf(flightOf(1, [...TAXI_OUT, ...wayOut(30)])) as [
    FilmFix[],
  ];
  const points = smoothTrack(track, plane, 0.5, [2, 4, 2]);
  const column = (of: Float32Array, c: number): number[] =>
    Array.from({ length: of.length / FILM_POINT }, (_, k) => {
      return of[k * FILM_POINT + c]!;
    });

  it("begins and ends where the flight does", () => {
    const last = track.at(-1)!;
    expect(points[0]).toBeCloseTo(plane.x(track[0]!.lng), 4);
    const end = points.slice(-FILM_POINT);
    expect(end[0]).toBeCloseTo(plane.x(last.lng), 4);
    expect(end[2]).toBeCloseTo((last.ft * 0.3048) / 1000, 4);
    expect(end[3]).toBeCloseTo(last.s, 1);
    expect(end[4]).toBeCloseTo((HOME_FT * 0.3048) / 1000, 4);
  });

  it("has evenly spaced points, whose clock never runs back", () => {
    const east = column(points, 0);
    const gaps = east.slice(1).map((x, k) => x - east[k]!);
    expect(Math.max(...gaps)).toBeLessThan(0.6);
    const clock = column(points, 3);
    expect(clock).toEqual([...clock].sort((a, b) => a - b));
  });

  it("is smoother than the fixes of the log", () => {
    const zigzag = track.map((fix, i) => ({
      ...fix,
      lat: fix.lat + (i % 2 ? 0.004 : -0.004),
    }));
    const spread = (made: Float32Array): number => {
      const north = column(made, 1);
      return north
        .slice(1)
        .reduce((sum, y, k) => sum + Math.abs(y - north[k]!), 0);
    };
    const raw = smoothTrack(zigzag, plane, 0.5, [0, 0, 0]);
    const soft = smoothTrack(zigzag, plane, 0.5, [2, 4, 2]);
    expect(spread(soft)).toBeLessThan(spread(raw) / 2);
  });

  it("has more of them where it taxies, if told to", () => {
    const fine = smoothTrack(track, plane, 0.5, [2, 4, 2], 0.01);
    expect((fine.length - points.length) / FILM_POINT).toBeCloseTo(49, -1);
  });

  it("makes something of a flight that stood still", () => {
    const still = track.map((fix) => ({ ...fix, ...track[0]! }));
    const made = smoothTrack(still, plane, 0.5, [2, 4, 2]);
    expect(made).toHaveLength(3 * FILM_POINT);
    expect(made.every(Number.isFinite)).toBe(true);
  });
});

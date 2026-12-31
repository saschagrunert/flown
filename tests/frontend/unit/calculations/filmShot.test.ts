import { describe, expect, it } from "vitest";
import {
  ease,
  FILM_HEIGHT,
  FILM_SECONDS,
  fromGlobe,
  OPENING_SECONDS,
  FILM_WIDTH,
  filmCamera,
  fitView,
  homeShot,
  liftAt,
  onFilm,
  yearShot,
  type FilmShot,
  type FilmView,
} from "../../../../flown/frontend/calculations/filmShot";
import {
  fieldTraffic,
  FILM_POINT,
  filmPlane,
  filmTracks,
  smoothTrack,
} from "../../../../flown/frontend/calculations/filmTracks";
import {
  flightOf,
  HOME,
  LANDING,
  ROUND,
  TAXI_IN,
  TAXI_OUT,
  wayIn,
  wayOut,
  type Fix,
} from "../../filmFixtures";

const HOME_KM = 0.1;
const AT: [number, number] = [HOME.lat, HOME.lon];
const plane = filmPlane(AT);

const VIEW: FilmView = {
  distance: 100,
  pitch: 50,
  bearing: 0,
  at: [0, 0, 0],
  shift: 0,
};

/** The traffic of `flights`, laid out as storyFilm.ts does */
function homeOf(...flights: Fix[][]) {
  const traffic = fieldTraffic(
    filmTracks(
      flights.map((_, id) => ({ id })),
      flights.flatMap((fixes, id) => flightOf(id, fixes)),
    ).values(),
    AT,
  );
  const points = traffic.tracks.map((track) =>
    smoothTrack(track, plane, 0.045, [2.6, 6, 4], 0.01),
  );
  const rounds = points.filter((_, index) =>
    traffic.rounds.includes(traffic.tracks[index]!),
  );
  const durations = traffic.tracks.map((track) => track.at(-1)!.s);
  return {
    tracks: points,
    durations,
    shot: homeShot(points, durations, rounds, HOME_KM),
  };
}

const SECONDS = Array.from({ length: FILM_SECONDS * 4 + 1 }, (_, i) => i / 4);

/** What holds for the clock and the camera of any shot */
function checkShot(shot: FilmShot, durations: readonly number[]): void {
  const clock = SECONDS.map(shot.clock);
  expect(clock).toEqual([...clock].sort((a, b) => a - b));
  // All of them are over before the words of the end come
  const over = Math.max(...durations.map((s, i) => shot.starts[i]! + s));
  expect(shot.clock(shot.card[1])).toBeGreaterThanOrEqual(over - 1e-6);
  expect(Math.min(...shot.starts)).toBeGreaterThanOrEqual(0);
  const views = SECONDS.map(shot.view);
  for (const { distance, pitch, bearing, at, shift } of views) {
    expect(
      [distance, pitch, bearing, ...at, shift].every(Number.isFinite),
    ).toBe(true);
  }
  // It draws back, never the other way
  const distances = views.map(({ distance }) => distance);
  distances.slice(1).forEach((distance, i) => {
    expect(distance).toBeGreaterThanOrEqual(distances[i]! - 1e-9);
  });
  expect(distances.at(-1)).toBeCloseTo(shot.end.distance, 3);
}

/** Where the points of `tracks` are in the last picture of `shot` */
function lastPicture(shot: FilmShot, tracks: readonly Float32Array[]) {
  const camera = filmCamera(shot.end, shot.fov);
  const spots = tracks.flatMap((track) =>
    Array.from({ length: track.length / FILM_POINT }, (_, k) => {
      const at = k * FILM_POINT;
      return onFilm(
        camera,
        track[at]!,
        track[at + 1]!,
        track[at + 2]! * shot.lift,
      )!;
    }),
  );
  const [xs, ys] = [0, 1].map((axis) => spots.map((spot) => spot[axis]!));
  return {
    left: Math.min(...xs!),
    right: Math.max(...xs!),
    top: Math.min(...ys!),
    bottom: Math.max(...ys!),
  };
}

describe("the camera of a film", () => {
  it("has what it looks at in the middle", () => {
    const [x, y] = onFilm(filmCamera(VIEW, 34), 0, 0, 0)!;
    expect(x).toBeCloseTo(FILM_WIDTH / 2, 6);
    expect(y).toBeCloseTo(FILM_HEIGHT / 2, 6);
  });

  it("has the east on the right, and what is up or north further up", () => {
    const camera = filmCamera(VIEW, 34);
    expect(onFilm(camera, 5, 0, 0)![0]).toBeGreaterThan(FILM_WIDTH / 2);
    expect(onFilm(camera, 0, 5, 0)![1]).toBeLessThan(FILM_HEIGHT / 2);
    expect(onFilm(camera, 0, 0, 5)![1]).toBeLessThan(FILM_HEIGHT / 2);
  });

  it("turns with the bearing", () => {
    const camera = filmCamera({ ...VIEW, bearing: 90 }, 34);
    expect(onFilm(camera, 5, 0, 0)![1]).toBeLessThan(FILM_HEIGHT / 2);
    expect(onFilm(camera, 0, 5, 0)![0]).toBeLessThan(FILM_WIDTH / 2);
  });

  it("moves the picture down by its shift, and nothing else", () => {
    const at = onFilm(filmCamera(VIEW, 34), 7, 3, 1)!;
    const moved = onFilm(filmCamera({ ...VIEW, shift: -0.25 }, 34), 7, 3, 1)!;
    expect(moved[0]).toBeCloseTo(at[0], 6);
    expect(moved[1] - at[1]).toBeCloseTo((0.25 * FILM_HEIGHT) / 2, 3);
  });

  it("does not see what is behind it", () => {
    expect(onFilm(filmCamera(VIEW, 34), 0, -500, 0)).toBeNull();
  });

  it("looks through a pixel along the way that ends on it", () => {
    const camera = filmCamera(
      { ...VIEW, pitch: 40, bearing: 70, shift: -0.3 },
      34,
    );
    const { eye, ray } = camera;
    for (const [right, up] of [
      [0, 0],
      [0.6, -0.8],
      [-1, 1],
    ] as const) {
      const [x, y, z] = [0, 1, 2].map(
        (i) =>
          eye[i]! + 90 * (ray[0][i]! + right * ray[1][i]! + up * ray[2][i]!),
      );
      const spot = onFilm(camera, x!, y!, z!)!;
      expect(spot[0]).toBeCloseTo(((1 + right) * FILM_WIDTH) / 2, 1);
      expect(spot[1]).toBeCloseTo(((1 - up) * FILM_HEIGHT) / 2, 1);
    }
  });

  it("eases without leaving its ends", () => {
    expect([0, 1, 1.5, 2, 9].map((t) => ease(1, 2, t))).toEqual([
      0, 0, 0.5, 1, 1,
    ]);
  });
});

describe("a view fitted to its flights", () => {
  it("backs off from points it is too near to see", () => {
    const track = new Float32Array([-90, -300, 0, 0, 0, 90, 300, 0, 9, 0]);
    const frame = { left: 100, right: 980, top: 300, bottom: 1600, strays: 0 };
    const view = fitView({ ...VIEW, distance: 9 }, [track], frame, 34, () => 1);
    const camera = filmCamera(view, 34);
    for (const [x, y] of [
      [-90, -300],
      [90, 300],
    ] as const) {
      const spot = onFilm(camera, x, y, 0)!;
      expect(spot[0]).toBeGreaterThan(80);
      expect(spot[0]).toBeLessThan(1000);
      expect(spot[1]).toBeGreaterThan(280);
      expect(spot[1]).toBeLessThan(1620);
    }
  });

  it("looks at a home base in the mountains as high as it is drawn", () => {
    const track = new Float32Array([-20, -30, 0, 0, 0, 20, 30, 0, 9, 0]);
    const frame = { left: 100, right: 980, top: 300, bottom: 1600, strays: 0 };
    const view = { ...VIEW, distance: 16, at: [0, 0, 1.6] as typeof VIEW.at };
    const { distance, at } = fitView(view, [track], frame, 34, liftAt);
    expect(distance).toBeGreaterThan(50);
    expect(at[2]).toBeCloseTo(1.6 * liftAt(distance), 6);
  });

  it("lifts a continent more than a circuit", () => {
    expect(liftAt(3000)).toBeGreaterThan(2 * liftAt(16));
  });
});

describe("the replay", () => {
  const line = (id: number, east: number, north: number): Fix[] =>
    Array.from({ length: 30 }, (_, step) => [
      (east * step) / 29,
      (north * step) / 29,
      3000 * Math.sin((Math.PI * step) / 29),
      60 + id,
    ]);
  const shotOf = (...flights: Fix[][]) => {
    const all = [
      ...filmTracks(
        flights.map((_, id) => ({ id })),
        flights.flatMap((fixes, id) => flightOf(id, fixes)),
      ).values(),
    ];
    const tracks = all.map((track) =>
      smoothTrack(track, plane, 0.45, [2, 6, 3]),
    );
    const durations = all.map((track) => track.at(-1)!.s);
    return { tracks, durations, shot: yearShot(tracks, durations, HOME_KM) };
  };

  it("ends with every flight under the words", () => {
    const { tracks, durations, shot } = shotOf(
      line(1, 400, 200),
      line(2, -100, -700),
      line(3, 20, 30),
    );
    checkShot(shot, durations);
    const { left, right, top, bottom } = lastPicture(shot, tracks);
    expect(left).toBeGreaterThan(30);
    expect(right).toBeLessThan(FILM_WIDTH - 20);
    expect(top).toBeGreaterThan(880);
    expect(bottom).toBeLessThan(1810);
  });

  it("ends with all of them however close to home they stayed", () => {
    for (const km of [1, 2, 5, 12, 50]) {
      const { tracks, shot } = shotOf(
        line(1, km, km / 2),
        line(2, -km, 0),
        line(3, 0, -km),
      );
      const { left, right, top, bottom } = lastPicture(shot, tracks);
      expect(left, `${km} km`).toBeGreaterThan(0);
      expect(right, `${km} km`).toBeLessThan(FILM_WIDTH);
      expect(top, `${km} km`).toBeGreaterThan(700);
      expect(bottom, `${km} km`).toBeLessThan(FILM_HEIGHT);
    }
  });

  it("falls from the whole Earth onto the same film", () => {
    // Across an ocean, a continent, and hops around the field
    for (const [east, north] of [
      [9000, 3000],
      [400, 700],
      [6, 4],
    ] as const) {
      const { shot } = shotOf(line(1, east, north), line(2, -east, 9));
      const whole = fromGlobe(shot);
      expect(whole.seconds).toBe(shot.seconds + OPENING_SECONDS);
      const falling = SECONDS.filter((t) => t <= OPENING_SECONDS);
      const distances = falling.map((t) => whole.view(t).distance);
      expect(distances[0]).toBeGreaterThan(30000);
      expect(distances).toEqual([...distances].sort((a, b) => b - a));
      // The globe gives way before anything flies, and the ground is flat
      // until it does
      expect([whole.globe(0), whole.rise(0)]).toEqual([1, 0]);
      expect(whole.globe(OPENING_SECONDS - 1e-6)).toBe(0);
      expect(whole.clock(OPENING_SECONDS - 0.3)).toBeLessThan(0);
      const setOff = whole.clock(OPENING_SECONDS - 1e-6);
      expect(setOff).toBeCloseTo(shot.clock(0), 3);
      // The ground lies on the globe for as long as that is seen
      expect(
        falling.filter((t) => whole.globe(t) > 0 && whole.bend(t) < 1),
      ).toEqual([]);
      // No words on the first picture
      expect(ease(...whole.opens, 0)).toBe(0);
      for (const t of [1, 5, 12, 19]) {
        const later = t + OPENING_SECONDS;
        expect(whole.view(later)).toEqual(shot.view(t));
        expect(whole.clock(later)).toBe(shot.clock(t));
        expect([
          whole.globe(later),
          whole.rise(later),
          whole.bend(later),
        ]).toEqual([0, 1, 0]);
      }
    }
  });

  it("makes a film of a single hop", () => {
    const { durations, shot } = shotOf(line(1, 2, 1));
    checkShot(shot, durations);
  });
});

describe("the traffic at the home base", () => {
  const pattern = [...TAXI_OUT, ...ROUND, ...ROUND, ...ROUND, ...TAXI_IN];

  it("opens on the apron and ends on the pattern", () => {
    const { tracks, durations, shot } = homeOf(
      pattern,
      [...TAXI_OUT, ...wayOut(30)],
      [...wayIn(30), ...LANDING, ...TAXI_IN],
    );
    checkShot(shot, durations);
    const opening = shot.view(0);
    expect(opening.distance).toBeLessThan(3);
    expect(Math.hypot(opening.at[0], opening.at[1])).toBeLessThan(1);
    // Those that taxi set off first
    expect(shot.starts[0]).toBe(0);
    const rounds = tracks.filter((_, index) => durations[index]! < 400);
    const { left, right } = lastPicture(shot, rounds.slice(0, 3));
    expect(right - left).toBeGreaterThan(500);
    expect(left).toBeGreaterThan(0);
    expect(right).toBeLessThan(FILM_WIDTH);
  });

  it("draws many fainter than few", () => {
    const few = homeOf(pattern).shot;
    const flights = Array.from({ length: 30 }, () => pattern);
    const { shot, durations } = homeOf(...flights);
    checkShot(shot, durations);
    expect(shot.heat).toBeLessThan(few.heat);
    expect(shot.line).toBeLessThan(few.line);
    // One after the other
    expect(new Set(shot.starts).size).toBeGreaterThan(50);
  });

  it("does without rounds, and without anyone who taxies", () => {
    const { durations, shot } = homeOf(
      wayOut(30),
      [...wayIn(30), ...LANDING],
      wayOut(12),
    );
    checkShot(shot, durations);
  });

  it("has the airfield on the right of the last picture", () => {
    for (const side of [1, -1]) {
      const mirrored = pattern.map(([x, y, z, s]): Fix => [x, side * y, z, s]);
      const { shot, tracks } = homeOf(mirrored);
      const camera = filmCamera(shot.end, shot.fov);
      const [field] = onFilm(camera, 0, 0, HOME_KM * shot.lift)!;
      const { left, right } = lastPicture(shot, tracks);
      expect(field).toBeGreaterThan((left + right) / 2);
    }
  });
});

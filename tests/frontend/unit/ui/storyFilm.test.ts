/**
 * A film of the story from its flights to its pictures, with WebGL and the
 * canvas under its words mocked: its ground, its names, its words and what
 * is asked of the graphics card. How it looks is not tested here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filmPlane,
  FILM_POINT,
  mapRow,
} from "../../../../flown/frontend/calculations/filmTracks";
import {
  buildStory,
  type StoryInput,
} from "../../../../flown/frontend/features/story";
import { storyFilms } from "../../../../flown/frontend/features/storyFilms";
import type { Airport } from "../../../../flown/frontend/types";
import {
  filmGround,
  groundElevation,
  tilesIn,
  groundMap,
  groundTiles,
} from "../../../../flown/frontend/ui/filmGround";
import {
  filmPoints,
  filmRamp,
} from "../../../../flown/frontend/ui/filmRenderer";
import {
  FILM_GLOBE_FRAGMENT,
  FILM_GROUND_FRAGMENT,
} from "../../../../flown/frontend/ui/filmShaders";
import {
  filmGlobe,
  globeImagery,
  globeLatitude,
} from "../../../../flown/frontend/ui/filmGlobe";
import {
  makeStoryFilm,
  type LoadGround,
} from "../../../../flown/frontend/ui/storyFilm";
import {
  tileKey,
  type StoryTile,
} from "../../../../flown/frontend/ui/storyArt";
import { recordCanvas } from "../../canvasRecorder";
import { writeTile } from "../../tileFixture";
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

const airport = (
  name: string,
  east: number,
  north: number,
  country: string,
): Airport => {
  const [lat, lon] = placeAt(east, north);
  return {
    name: `XX${name.slice(0, 2).toUpperCase()} ${name}`,
    code: `XX${name.slice(0, 2).toUpperCase()}`,
    lat,
    lon,
    country,
  };
};
const AIRPORTS = [
  HOME,
  airport("Away", 30, 0, "CZ"),
  // Two so near each other that only one name fits beside its place
  airport("Bad Langensalza-Unterstadt", 30.2, 0.1, "DE"),
  airport("Czestochowa", 200, 100, "PL"),
];

const FLIGHTS: [number, number, Fix[]][] = [
  [0, 1, [...TAXI_OUT, ...wayOut(30)]],
  [1, 0, [...wayIn(30), ...LANDING, ...TAXI_IN]],
  [0, 0, [...TAXI_OUT, ...ROUND, ...ROUND, ...ROUND, ...TAXI_IN]],
  [0, 2, [...TAXI_OUT, ...wayOut(30), [30.2, 0.1, 0, 20]]],
  [0, 3, [...TAXI_OUT, ...wayOut(30), [200, 100, 0, 3000]]],
];

const INPUT: StoryInput = {
  year: "2026",
  aircraft: "all",
  stats: {
    total_points: 100,
    num_paths: FLIGHTS.length,
    num_airports: AIRPORTS.length,
    airport_names: AIRPORTS.map(({ name }) => name),
    num_aircraft: 1,
    aircraft_list: [],
    total_distance_km: 1852,
    total_distance_nm: 1000,
  },
  fleet: [],
  paths: FLIGHTS.map(([from, to], id) => ({
    id,
    start_airport: AIRPORTS[from]!.name,
    end_airport: AIRPORTS[to]!.name,
  })),
  segments: FLIGHTS.flatMap(([, , fixes], id) => flightOf(id, fixes)),
  airports: new Map(AIRPORTS.map((place) => [place.name, place])),
  homeBase: HOME.name,
  newAreaKm2: null,
};
const [REPLAY, TRAFFIC] = storyFilms(INPUT, buildStory(INPUT)) as [
  ReturnType<typeof storyFilms>[number],
  ReturnType<typeof storyFilms>[number],
];

type Gl = Record<string, unknown> & {
  extensions: string[];
  drawArraysInstanced: ReturnType<typeof vi.fn>;
};

/** A WebGL2 context: a name in capitals is a constant, any other a method */
function mockGl(answers: Record<string, unknown> = {}): Gl {
  const known: Record<string, unknown> = {
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: vi.fn(() => "a varying is not written"),
    checkFramebufferStatus: vi.fn(() => "FRAMEBUFFER_COMPLETE"),
    isContextLost: vi.fn(() => false),
    getUniformLocation: vi.fn((_program: unknown, name: string) => name),
    getExtension: vi.fn(() => ({ loseContext })),
    ...answers,
  };
  return new Proxy(known, {
    get: (target, name: string) =>
      (target[name] ??= /^[A-Z]/.test(name) ? name : vi.fn(() => ({}))),
  }) as Gl;
}
const loseContext = vi.fn();

/**
 * Canvases with a recorded 2D context, whose pixels all are `shade`, and
 * `gl` for the one of the film
 */
function stubCanvas(gl: Gl | null, shade = 120) {
  const recorder = recordCanvas({
    pixels: (data) => data.fill(shade),
  });
  const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  const flat = spy.getMockImplementation()!;
  spy.mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    return (kind === "webgl2" ? gl : flat.call(this, kind as "2d")) as null;
  });
  return recorder;
}

const close = vi.fn();
const bitmap = (): ImageBitmap => ({ width: 256, height: 256, close });
const all = (tiles: readonly StoryTile[]) =>
  new Map(tiles.map((tile) => [tileKey(tile), bitmap()]));
const MAP_TILE = writeTile({
  water: [
    {
      type: 3,
      lines: [
        [
          [0, 0],
          [4096, 0],
          [0, 4096],
        ],
      ],
    },
  ],
});
const everything = vi.fn<LoadGround>((imagery, elevation, map) =>
  Promise.resolve({
    tiles: all(imagery),
    elevation: all(elevation),
    map: new Map(map.map((tile) => [tileKey(tile), MAP_TILE])),
  }),
);
const NOTHING = { tiles: new Map(), elevation: new Map(), map: new Map() };
const nothing: LoadGround = () => Promise.resolve(NOTHING);
const FLAGS = new Map(
  ["DE", "CZ", "PL"].map((country) => [
    country,
    document.createElement("canvas"),
  ]),
);

afterEach(() => {
  vi.restoreAllMocks();
  loseContext.mockReset();
  close.mockReset();
});

describe("the ground of a film", () => {
  const at: [number, number] = [HOME.lat, HOME.lon];
  const plane = filmPlane(at);

  it("covers what it is asked for with a few tiles", () => {
    for (const reach of [15, 200, 3000]) {
      const tiles = groundTiles(plane, at, 3, -2, reach);
      expect(tiles.count).toBeLessThanOrEqual(14);
      stubCanvas(null);
      const { box } = filmGround(tiles, NOTHING, plane, at, 0);
      const [west, north, east, south] = box;
      expect(west).toBeLessThanOrEqual(3 - reach);
      expect(east).toBeGreaterThanOrEqual(3 + reach);
      expect(north).toBeGreaterThanOrEqual(-2 + reach);
      expect(south).toBeLessThanOrEqual(-2 - reach);
      expect(groundElevation(tiles)).toHaveLength(tilesIn(tiles).length / 4);
    }
  });

  it("asks for no tile beyond the poles", () => {
    const north: [number, number] = [84, 20];
    const tiles = groundTiles(filmPlane(north), north, 0, 0, 900);
    const rows = tilesIn(tiles).map(([, , y]) => y);
    expect(tiles.row).toBeLessThan(0);
    expect(Math.min(...rows)).toBe(0);
  });

  it("has a map in detail around the home base", () => {
    const recorder = stubCanvas(null);
    const tiles = groundTiles(plane, at, 3, -2, 15);
    const wanted = groundMap(tiles, at);
    expect(new Set(wanted.map(([zoom]) => zoom))).toEqual(
      new Set([tiles.zoom - 1, 14]),
    );
    const map = new Map(wanted.map((tile) => [tileKey(tile), MAP_TILE]));
    const ground = filmGround(tiles, { ...NOTHING, map }, plane, at, 0);
    const [west, north, east, south] = ground.fieldBox;
    for (const side of [-west, north, east, -south]) {
      expect(side).toBeGreaterThan(2);
      expect(side).toBeLessThan(5);
    }
    expect(ground.field.width).toBe(4096);
    expect(ground.map.width).toBeLessThanOrEqual(3072);
    expect(recorder.calls("clip")).toHaveLength(wanted.length);
    const bare = filmGround(tiles, NOTHING, plane, at, 0);
    expect([bare.map.width, bare.field.width]).toEqual([1, 1]);
    // Or it would hide the other one around the home base
    expect(bare.fieldBox[0]).toBeGreaterThan(1e5);
  });

  it("fills a missing tile near home with the map of all of it", () => {
    const recorder = stubCanvas(null);
    const tiles = groundTiles(plane, at, 0, 0, 20);
    const [missing, ...rest] = groundMap(tiles, at).filter(
      ([zoom]) => zoom === 14,
    );
    const far = groundMap(tiles, at).filter(([zoom]) => zoom !== 14);
    const map = new Map([...far, ...rest].map((t) => [tileKey(t), MAP_TILE]));
    const { field } = filmGround(tiles, { ...NOTHING, map }, plane, at, 0);
    const drawn = recorder
      .calls("drawImage")
      .filter((args) => args.length === 9);
    expect(missing).toBeDefined();
    expect(drawn).toHaveLength(1);
    const [, left, top, width, , x, y, side] = drawn[0] as number[];
    expect([x, y, side]).toEqual([0, 0, field.width / 4]);
    // From within the picture of all of it
    for (const from of [left!, top!]) {
      expect(from).toBeGreaterThan(0);
      expect(from + width!).toBeLessThan(3072);
    }
  });

  it("has the world under it, and squares in between as far as it is", () => {
    stubCanvas(null);
    for (const [reach, levels] of [
      [2000, 1],
      [600, 2],
      [20, 3],
    ] as const) {
      const tiles = groundTiles(plane, at, 0, 0, reach);
      const wanted = globeImagery(tiles, at);
      expect(wanted).toHaveLength(64 * levels);
      const globe = filmGlobe(tiles, all(wanted), plane, at)!;
      const { world, between } = globe;
      // The ground goes on top only as a whole
      expect(globe.ground[0]).toBe(1e6);
      const whole = all([...wanted, ...tilesIn(tiles)]);
      expect(filmGlobe(tiles, whole, plane, at)!.ground[0]).toBeLessThan(0);
      const [west, north, east, south] = world.box;
      expect(east - west).toBeCloseTo(plane.world, 3);
      expect(north - south).toBeCloseTo(plane.world, 3);
      const used = between.filter(({ picture }) => picture.width > 1);
      expect(used).toHaveLength(levels - 1);
      for (const { box } of used) {
        expect(box[0]).toBeLessThan(0);
        expect(box[2]).toBeGreaterThan(0);
        expect(box[2] - box[0]).toBeLessThan(plane.world / 2);
      }
      // A hole in one of those shows the world, one in the world is none
      const [first] = wanted;
      const last = wanted.at(-1)!;
      const without = (tile: StoryTile) =>
        filmGlobe(
          tiles,
          all(wanted.filter((other) => other !== tile)),
          plane,
          at,
        );
      expect(without(first!)).toBeNull();
      if (levels > 1) {
        const left = without(last)!.between;
        expect(left.filter(({ picture }) => picture.width > 1)).toHaveLength(
          levels - 2,
        );
      }
    }
  });

  it("is night and level without a tile, as high as home", () => {
    stubCanvas(null);
    const tiles = groundTiles(plane, at, 0, 0, 20);
    const { heights } = filmGround(tiles, NOTHING, plane, at, 0.5);
    expect(heights.every((height) => height === 0.5)).toBe(true);
  });
});

describe("what the graphics card gets", () => {
  it("is a stretch between two points of a flight, none between two", () => {
    const track = (x: number): Float32Array =>
      new Float32Array([x, 0, 1, 0, 0, x + 1, 0, 1, 10, 0]);
    const points = filmPoints([track(0), track(50)], {
      starts: [0, 100],
      reach: [6, 13],
    });
    const rows = Array.from(
      { length: points.length / (FILM_POINT + 1) },
      (_, k) => Array.from(points.slice(k * 6, k * 6 + 6)),
    );
    expect(rows.map(([x]) => x)).toEqual([0, 0, 1, 1, 50, 50, 51, 51]);
    // The clock of the second begins as it sets off
    expect(rows.map((row) => row[3])).toEqual([
      0, 0, 10, 10, 100, 100, 110, 110,
    ]);
    // One stretch of the first is drawn; the second is too far from home
    expect(rows.map((row) => row[5])).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
  });

  it("is the heat from clear to white", () => {
    const ramp = filmRamp();
    expect(ramp).toHaveLength(1024);
    expect(ramp[3]).toBeLessThan(10);
    expect(ramp[1023]).toBeGreaterThan(200);
  });
});

describe("a film", () => {
  it("draws its flights over its ground at any second", async () => {
    const gl = mockGl();
    stubCanvas(gl);
    const film = await makeStoryFilm(TRAFFIC, FLAGS, everything);
    expect([film.canvas.width, film.canvas.height]).toEqual([1080, 1920]);
    // The tiles are on the graphics card now
    expect(close).toHaveBeenCalled();
    film.draw(0);
    expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(4);
    film.draw(7);
    expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(8);
    film.destroy();
    expect(loseContext).toHaveBeenCalledOnce();
  });

  it("says what it is, then nothing, then what it showed", async () => {
    const recorder = stubCanvas(mockGl());
    const film = await makeStoryFilm(TRAFFIC, FLAGS, everything);
    const textsAt = (t: number): string => {
      const before = recorder.texts().length;
      film.draw(t);
      return recorder.texts().slice(before).join(" ");
    };
    expect(textsAt(0.5)).toContain("Halle-Oppin, 2026");
    expect(textsAt(6)).toBe("");
    const end = textsAt(14.9);
    expect(end).toContain("3 out, 1 in, 3 rounds");
    // Whose pictures the ground is made of
    expect(end).toContain("EOX");
    expect(end).toContain("Elevation: Terrain Tiles");
    expect(end).toContain("OpenFreeMap");
  });

  it("keeps a long name in the picture", async () => {
    const recorder = stubCanvas(mockGl());
    const unit = `Halfway to ${"Hessental ".repeat(9)}`;
    const label = `EDTY - ${"Hessental ".repeat(9)}`;
    const card = { ...TRAFFIC.card, unit, label };
    const film = await makeStoryFilm({ ...TRAFFIC, card }, FLAGS, everything);
    film.draw(14.9);
    expect(recorder.texts()).toContain(unit);
    // Half its size a letter (canvasRecorder.ts), and a column of 912
    const sizesOf = (weight: number): number[] =>
      recorder.calls("font=").map(([font]) => {
        const [is, size] = String(font).split(" ");
        return is === String(weight) ? parseFloat(size!) : NaN;
      });
    const fits = (2 * 912) / unit.length;
    expect(sizesOf(600).some((size) => Math.abs(size - fits) < 1)).toBe(true);
    // The label is spaced, which gets as much smaller: 4 for each 34
    const spaced = 912 / ((0.5 + 4 / 34) * label.length);
    expect(sizesOf(650).some((size) => Math.abs(size - spaced) < 1)).toBe(true);
  });

  it("looks at the home base where the ground of it is not known", async () => {
    const gl = mockGl();
    stubCanvas(gl);
    const aimOf = async (groundFt: number | undefined): Promise<number> => {
      const bare = (track: (typeof TRAFFIC.tracks)[number]) =>
        track.map((fix) => ({ ...fix, groundFt }));
      const film = await makeStoryFilm(
        { ...TRAFFIC, tracks: TRAFFIC.tracks.map(bare), rounds: [] },
        FLAGS,
        nothing,
      );
      film.draw(0);
      const aims = (gl["uniform3fv"] as ReturnType<typeof vi.fn>).mock.calls;
      const last = aims.filter(([at]) => at === "u_aim").at(-1)!;
      return (last[1] as number[])[2]!;
    };
    expect(await aimOf(undefined)).toBeCloseTo(await aimOf(HOME_FT), 1);
    expect(await aimOf(undefined)).toBeGreaterThan(0.2);
  });

  it("has the ground of its tiles under a flight the build knows none of", async () => {
    const gl = mockGl();
    // As elevation (Terrarium) some 385 m above the sea
    stubCanvas(gl, 129);
    /** The last number of each point, in kilometres (filmPoints) */
    const groundsOf = async (
      groundFt: number | undefined,
      load: LoadGround,
    ) => {
      (gl["bufferData"] as ReturnType<typeof vi.fn>).mockClear();
      const bare = (track: (typeof TRAFFIC.tracks)[number]) =>
        track.map((fix) => ({ ...fix, groundFt }));
      await makeStoryFilm(
        { ...TRAFFIC, tracks: TRAFFIC.tracks.map(bare), rounds: [] },
        FLAGS,
        load,
      );
      const uploads = (gl["bufferData"] as ReturnType<typeof vi.fn>).mock.calls
        .map(([, data]) => data as Float32Array)
        // Not the corners of the ground, which are whole numbers
        .filter((data) => data.some((value) => value % 1));
      const points = uploads.reduce((a, b) => (b.length > a.length ? b : a));
      return Array.from(points).filter((_, at) => at % (FILM_POINT + 1) === 4);
    };
    const known = await groundsOf(1000, everything);
    expect(known[0]).toBeCloseTo(0.3048, 3);
    const filled = await groundsOf(undefined, everything);
    for (const km of filled) expect(km).toBeCloseTo(0.385, 2);
    // Nor do the tiles that would say
    expect(new Set(await groundsOf(undefined, nothing))).toEqual(new Set([0]));
  });

  it("names places, home from the start and others as they are reached", async () => {
    const recorder = stubCanvas(mockGl());
    const film = await makeStoryFilm(REPLAY, FLAGS, everything);
    const names = recorder.texts().join(" ");
    expect(names).toContain("Halle-Oppin");
    expect(names).toContain("Czestochowa");
    // On two lines, and its country goes without saying
    expect(names).toMatch(/Bad Langensalza-? ?Unterstadt/);
    const drawn = (t: number): number => {
      const count = (): number => recorder.calls("drawImage").length;
      const before = count();
      film.draw(t);
      return count() - before;
    };
    expect(drawn(5)).toBe(1);
    // Home and at least two others, and the flags of three countries
    expect(drawn(21)).toBeGreaterThanOrEqual(6);
  });

  it("needs no map where the camera stays far away", async () => {
    stubCanvas(mockGl());
    await makeStoryFilm(REPLAY, FLAGS, everything);
    const [ground, globe] = everything.mock.calls.slice(-2);
    expect(ground![1]).not.toEqual([]);
    expect(ground![2]).toEqual([]);
    // What is only for the globe comes after, and nothing twice
    expect(globe!.slice(1)).toEqual([[], []]);
    const keys = [...ground![0], ...globe![0]].map(tileKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("3/0/0");
  });

  it("begins the replay on the plain Earth", async () => {
    const recorder = stubCanvas(mockGl());
    const film = await makeStoryFilm(REPLAY, FLAGS, everything);
    expect(film.seconds).toBe(21.5);
    const names = recorder.texts().length;
    film.draw(0);
    expect(recorder.texts()).toHaveLength(names);
    // It has no words but those of the places until its end
    for (const t of [2, 3.5, 6]) film.draw(t);
    expect(recorder.texts()).toHaveLength(names);
    film.draw(21);
    const words = recorder.texts().slice(names).join("");
    expect(words).toContain("2026");
    expect(words).toContain("5 flights");
  });

  it("begins over its ground without all of the world", async () => {
    const gl = mockGl();
    const recorder = stubCanvas(gl);
    const film = await makeStoryFilm(REPLAY, FLAGS, (imagery, ...rest) =>
      everything(
        imagery.filter((tile) => tileKey(tile) !== "3/0/0"),
        ...rest,
      ),
    );
    expect(film.seconds).toBe(19);
    film.draw(18);
    expect(recorder.texts().join("")).toContain("2026");
    const fragments = (gl["shaderSource"] as ReturnType<typeof vi.fn>).mock
      .calls;
    expect(fragments.flat()).not.toContain(FILM_GLOBE_FRAGMENT);
  });

  it("draws one of each place on the ball, however wide its ground is", async () => {
    const gl = mockGl();
    stubCanvas(gl);
    await makeStoryFilm(REPLAY, FLAGS, everything);
    const sources = (gl["shaderSource"] as ReturnType<typeof vi.fn>).mock.calls;
    expect(sources.flat()).toContain(FILM_GROUND_FRAGMENT);
    expect(FILM_GROUND_FRAGMENT).toMatch(/u_bend > 0\.0 && .*u_wide\) discard/);
  });

  it("leaves the sine of the latitude to no graphics chip", async () => {
    // Off by a thousandth there, it put the ground beside the airplane in
    // the far north
    const gl = mockGl();
    stubCanvas(gl);
    await makeStoryFilm(REPLAY, FLAGS, everything);
    const sources = (gl["shaderSource"] as ReturnType<typeof vi.fn>).mock.calls;
    expect(String(sources)).not.toMatch(/(?:sin|cos)\(u_lat/);
    const [sine, cosine, up] = globeLatitude(78);
    expect(sine).toBeCloseTo(0.97815, 5);
    expect(cosine).toBeCloseTo(0.20791, 5);
    // Of a turn, as far up the map as the plane of the film has it
    expect(up / (2 * Math.PI)).toBeCloseTo(mapRow(0) - mapRow(78), 9);
  });

  it("claims no credit for a ground that did not arrive", async () => {
    const recorder = stubCanvas(mockGl());
    const film = await makeStoryFilm(TRAFFIC, new Map(), nothing);
    film.draw(14.9);
    expect(recorder.texts().join(" ")).not.toMatch(/EOX|OpenFreeMap/);
  });

  it.each([
    ["has no WebGL 2", null, /No WebGL 2/],
    ["cannot add up light", mockGl({ getExtension: () => null }), /No canvas/],
    [
      "does not compile a shader",
      mockGl({
        getShaderParameter: () => false,
        getShaderInfoLog: () => "a word it does not know",
      }),
      /not compile: a word it does not know/,
    ],
    [
      "does not link its shaders",
      mockGl({ getProgramParameter: () => false }),
      /not link: a varying/,
    ],
    [
      "cannot draw into light",
      mockGl({ checkFramebufferStatus: () => 0 }),
      /No light/,
    ],
  ])("says so where a browser %s", async (_, gl, message) => {
    stubCanvas(gl);
    await expect(makeStoryFilm(TRAFFIC, FLAGS, nothing)).rejects.toThrow(
      message,
    );
  });

  it("keeps no shader beside the programs it is linked into", async () => {
    const gl = mockGl();
    stubCanvas(gl);
    await makeStoryFilm(TRAFFIC, FLAGS, nothing);
    const calls = (name: string): number =>
      (gl[name] as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(calls("createShader")).toBeGreaterThan(0);
    expect(calls("deleteShader")).toBe(calls("createShader"));
  });

  it("draws many years in longer steps", async () => {
    const points = async (times: number): Promise<number> => {
      const gl = mockGl();
      stubCanvas(gl);
      const film = await makeStoryFilm(
        {
          ...TRAFFIC,
          tracks: Array.from({ length: times }, () => TRAFFIC.tracks).flat(),
        },
        FLAGS,
        nothing,
      );
      film.draw(1);
      return (gl.drawArraysInstanced.mock.calls[0] as number[])[3]!;
    };
    const one = await points(1);
    expect(one).toBeGreaterThan(1000);
    expect(await points(400)).toBeLessThan(Math.min(1.5e6, 200 * one));
  });

  it("does not go on once its canvas is lost", async () => {
    const gl = mockGl();
    stubCanvas(gl);
    const film = await makeStoryFilm(TRAFFIC, FLAGS, nothing);
    gl["isContextLost"] = () => true;
    expect(() => film.draw(1)).toThrow(/lost/);
  });
});

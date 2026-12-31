import { describe, expect, it } from "vitest";
import {
  buildStory,
  type Story,
  type StoryInput,
  type StorySlide,
} from "../../../../flown/frontend/features/story";
import type {
  Airport,
  FilteredStatistics,
  PathInfo,
  PathSegment,
} from "../../../../flown/frontend/types";
import { SATELLITE_TILE_URL } from "../../../../flown/frontend/ui/satellite";
import {
  coverTiles,
  slideSteps,
  STORY_ELEVATION_URL,
  STORY_HEIGHT,
  STORY_IMAGERY_URL,
  STORY_WIDTH,
  tileKey,
  type StoryAssets,
} from "../../../../flown/frontend/ui/storyArt";
import { TERRAIN_TILE_URL } from "../../../../flown/frontend/ui/terrain";
import { recordCanvas } from "../../canvasRecorder";

/** Draw a slide in one go */
function paintSlide(
  ...args: Parameters<typeof slideSteps>
): HTMLCanvasElement | null {
  const steps = slideSteps(...args);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

const airport = (
  code: string,
  place: string,
  lat: number,
  lon: number,
  country = "DE",
): Airport => ({ name: `${code} ${place}`, lat, lon, code, country });

const HALLE = airport("EDAQ", "Halle-Oppin", 51.55, 11.94);
const DESSAU = airport("EDAD", "Dessau", 51.83, 12.19);
const MAGDEBURG = airport("EDBM", "Magdeburg City", 52.07, 11.63);
const SALZBURG = airport("LOWS", "Salzburg", 47.79, 13, "AT");
const PORTOROZ = airport("LJPZ", "Portorož", 45.47, 13.61, "SI");
const LONG = airport(
  "EDXX",
  "Sankt Michaelisdonn an der Unterelbe",
  51.2,
  11.2,
);
const STRIP: Airport = { name: "Grass strip", lat: 51.6, lon: 12.6 };
const AIRPORTS = [HALLE, DESSAU, MAGDEBURG, SALZBURG, PORTOROZ, LONG, STRIP];

/** A flight from `from` to `to` that climbs to `top` feet half way */
function leg(
  id: number,
  from: Airport,
  to: Airport,
  top: number,
  ground?: (share: number) => number,
  steps = 24,
): PathSegment[] {
  const at = (step: number): [number, number] => [
    from.lat + ((to.lat - from.lat) * step) / steps,
    from.lon + ((to.lon - from.lon) * step) / steps,
  ];
  return Array.from({ length: steps }, (_, step) => ({
    path_id: id,
    coords: [at(step), at(step + 1)],
    altitude_ft: 400 + (top - 400) * Math.sin((Math.PI * step) / steps),
    groundspeed_knots: 110,
    ...(ground ? { ground_ft: ground(step / steps) } : {}),
  }));
}

/** A circuit around the home base, as a flight of its own */
function circuit(id: number): PathSegment[] {
  const steps = 16;
  const at = (step: number): [number, number] => [
    HALLE.lat + 0.02 * Math.sin((2 * Math.PI * step) / steps),
    HALLE.lon + 0.04 * Math.cos((2 * Math.PI * step) / steps) - 0.04,
  ];
  return Array.from({ length: steps }, (_, step) => ({
    path_id: id,
    coords: [at(step), at(step + 1)],
    altitude_ft: 400 + 1000 * Math.sin((Math.PI * step) / steps),
    groundspeed_knots: 80,
  }));
}

const PATHS: PathInfo[] = [
  {
    id: 1,
    start_airport: HALLE.name,
    end_airport: PORTOROZ.name,
    end_time: 11100,
    max_altitude_ft: 11500,
  },
  { id: 2, start_airport: HALLE.name, end_airport: DESSAU.name },
  { id: 3, start_airport: HALLE.name, end_airport: MAGDEBURG.name },
  { id: 4, start_airport: SALZBURG.name, end_airport: LONG.name },
  { id: 5, start_airport: HALLE.name, end_airport: HALLE.name },
  { id: 6, start_airport: HALLE.name, end_airport: STRIP.name },
];

const SEGMENTS = [
  // Over the Alps, which stand highest two thirds of the way
  ...leg(1, HALLE, PORTOROZ, 11500, (share) =>
    share > 0.55 && share < 0.8 ? 7000 : 600,
  ),
  ...leg(2, HALLE, DESSAU, 2500),
  ...leg(3, HALLE, MAGDEBURG, 3000),
  ...leg(4, SALZBURG, LONG, 8000),
  ...circuit(5),
  ...leg(6, HALLE, STRIP, 2000),
];

function statsOf(fields: Partial<FilteredStatistics> = {}): FilteredStatistics {
  return {
    total_points: 100,
    num_paths: PATHS.length,
    num_airports: AIRPORTS.length,
    airport_names: AIRPORTS.map(({ name }) => name),
    num_aircraft: 1,
    aircraft_list: [],
    total_distance_km: 846,
    total_distance_nm: 456.8,
    max_altitude_ft: 11500,
    total_altitude_gain_ft: 185000,
    max_groundspeed_knots: 172,
    longest_flight_nm: 371.3,
    total_flight_time_seconds: 59 * 3600,
    landings: {
      landings: 40,
      touchAndGoes: 12,
      goArounds: 1,
      mostTouchAndGoes: 6,
      busiestRunway: { airport: "EDAQ", runway: "29", share: 0.71 },
    },
    ...fields,
  };
}

function storyOf(fields: Partial<StoryInput> = {}): Story {
  return buildStory({
    year: "2026",
    aircraft: "all",
    stats: statsOf(),
    fleet: [{ registration: "D-EAAA", type: "C182", flights: 6 }],
    paths: PATHS,
    segments: SEGMENTS,
    airports: new Map(AIRPORTS.map((entry) => [entry.name, entry])),
    homeBase: HALLE.name,
    newAreaKm2: 20000,
    ...fields,
  });
}

function slideOf(story: Story, id: StorySlide["id"]): StorySlide {
  const slide = story.slides.find((entry) => entry.id === id);
  if (!slide) throw new Error(`no ${id} slide`);
  return slide;
}

/** A picture a context draws: the tests need it to be itself only */
const picture = (name: string): ImageBitmap & HTMLImageElement =>
  ({ name, width: 256, height: 256 }) as unknown as ImageBitmap &
    HTMLImageElement;

/** Hills: the elevation rises to the east, and a corner has no tile */
function hills(data: Uint8ClampedArray, width: number): void {
  for (let at = 0; at < data.length; at += 4) {
    const x = (at / 4) % width;
    const y = Math.floor(at / 4 / width);
    if (x < 40 && y < 40) continue;
    // Terrarium: 32768 is the sea, and the east half is below it
    data[at] = x < width / 2 ? 127 : 128;
    data[at + 1] = (x * 7 + y * 3) % 256;
    data[at + 3] = 255;
  }
}

describe("the story's tiles", () => {
  it("are the map's own imagery and the 3D view's own elevation", () => {
    // Copies, since the three are in bundles of their own (build.js)
    expect(STORY_IMAGERY_URL).toBe(SATELLITE_TILE_URL);
    expect(STORY_ELEVATION_URL).toBe(TERRAIN_TILE_URL);
  });

  it("go by zoom, column and row", () => {
    expect(tileKey([7, 68, 42])).toBe("7/68/42");
  });
});

describe("coverTiles", () => {
  it("are the ground the cover shows, at one zoom and not too many", () => {
    recordCanvas();

    const tiles = coverTiles(storyOf());

    expect(tiles.length).toBeGreaterThan(4);
    expect(tiles.length).toBeLessThanOrEqual(48);
    expect(new Set(tiles.map(([zoom]) => zoom)).size).toBe(1);
    const [zoom] = tiles[0]!;
    // The tile of the home base is among them
    const column = Math.floor(((HALLE.lon + 180) / 360) * 2 ** zoom);
    const row = Math.floor(
      ((1 - Math.asinh(Math.tan((HALLE.lat * Math.PI) / 180)) / Math.PI) / 2) *
        2 ** zoom,
    );
    expect(tiles.map(tileKey)).toContain(tileKey([zoom, column, row]));
    expect(new Set(tiles.map(tileKey)).size).toBe(tiles.length);
  });

  it("are fewer and coarser for flights across a continent", () => {
    recordCanvas();
    const far = airport("KJFK", "New York", 40.64, -73.78, "US");

    const tiles = coverTiles(
      storyOf({
        paths: [{ id: 1 }],
        segments: leg(1, HALLE, far, 30000),
      }),
    );

    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThanOrEqual(48);
    expect(tiles[0]?.[0]).toBeLessThan(6);
  });

  it("keep to their number where the finest zoom would take more", () => {
    recordCanvas();
    // Along the equator the slide is as wide as 72 tiles at zoom 6
    const [west, east] = [-15, 15].map((lon) =>
      airport("X" + lon, "Field " + lon, 0, lon, "GA"),
    ) as [Airport, Airport];

    const tiles = coverTiles(
      storyOf({ paths: [{ id: 1 }], segments: leg(1, west, east, 9000) }),
    );

    expect(tiles.length).toBeGreaterThan(8);
    expect(tiles.length).toBeLessThanOrEqual(48);
  });

  it("are none without flights, a cover or a canvas", () => {
    recordCanvas();
    const story = storyOf();

    expect(coverTiles(storyOf({ segments: [] }))).toEqual([]);
    expect(coverTiles({ ...story, slides: story.slides.slice(1) })).toEqual([]);
  });

  it("are none where the browser gives no canvas", () => {
    recordCanvas({ without: () => true });

    expect(coverTiles(storyOf())).toEqual([]);
  });
});

describe("slideSteps", () => {
  it("draws a slide of the story's size with its words", () => {
    const recorder = recordCanvas();
    const story = storyOf();

    for (const slide of story.slides) {
      const canvas = paintSlide(story, slide);

      expect(canvas?.width).toBe(STORY_WIDTH);
      expect(canvas?.height).toBe(STORY_HEIGHT);
    }

    const glyphs = recorder.texts().join("");
    const lines = recorder.texts().join(" ");
    for (const slide of story.slides) {
      // The label and the figure go letter by letter, the rest in lines
      expect(glyphs).toContain(slide.label.toUpperCase());
      expect(glyphs).toContain(slide.figure);
      expect(lines).toContain(slide.unit);
      for (const note of slide.notes) expect(lines).toContain(note);
      if (slide.caption) expect(lines).toContain(slide.caption);
    }
    expect(story.slides.map((slide) => slide.id)).toEqual([
      "cover",
      "distance",
      "destinations",
      "climb",
      "landings",
    ]);
  });

  it("is null where the browser gives no canvas", () => {
    recordCanvas({ without: () => true });
    const story = storyOf();

    expect(paintSlide(story, slideOf(story, "cover"))).toBeNull();
  });

  it("draws every slide without the canvases of its heat", () => {
    // The slide's own canvas alone: no heat and no ground, the rest as ever
    const recorder = recordCanvas({ without: (index) => index > 0 });
    const story = storyOf();
    const tiles = new Map([["7/68/42", picture("tile")]]);

    const canvas = paintSlide(story, slideOf(story, "cover"), {
      flags: new Map(),
      tiles,
      elevation: tiles,
    });

    expect(canvas).not.toBeNull();
    expect(recorder.contexts).toHaveLength(1);
    expect(recorder.texts()).toContain("EDAQ");
    expect(recorder.texts().join(" ")).not.toContain("Imagery");
  });

  it("stops between the strokes of the heat, and lets go of it", () => {
    const recorder = recordCanvas();
    const story = storyOf();
    const steps = slideSteps(story, slideOf(story, "destinations"));
    let strokes = 0;
    while (!steps.next().done) strokes++;
    expect(strokes).toBeGreaterThan(2);

    // Closed after the first of them
    const before = recorder.contexts.length;
    const closed = slideSteps(story, slideOf(story, "destinations"));
    closed.next();
    const heat = recorder.contexts.at(-1)!;
    expect(recorder.contexts.length).toBeGreaterThan(before + 1);
    expect(heat.canvas.width).toBe(STORY_WIDTH);
    closed.return(null);
    for (const { canvas } of recorder.contexts.slice(before)) {
      expect(canvas.width).toBe(0);
    }
  });

  it("makes a long figure as small as fits the column", () => {
    const recorder = recordCanvas();
    const story = storyOf({ year: "all" });

    paintSlide(story, slideOf(story, "cover"));

    const sizes = recorder
      .calls("font=")
      .map(([font]) => Number(/(\d+(?:\.\d+)?)px/.exec(String(font))?.[1]))
      .filter((size) => size > 100);
    // "All years" at 320 px is wider than the column, "2026" is not
    expect(Math.max(...sizes)).toBe(320);
    expect(sizes.at(-1)).toBeLessThan(320);
    expect(sizes.at(-1)).toBeGreaterThan(150);
  });

  describe("notes", () => {
    const noted = (note: string): string[] => {
      const recorder = recordCanvas();
      const story = storyOf();
      paintSlide(story, { ...slideOf(story, "climb"), notes: [note] });
      return recorder.texts();
    };

    it("break after a comma where they take two lines", () => {
      // 43 letters to a line, as the recorder measures them
      const texts = noted(
        "Flown in the C182, DA20, C172 and DA40, at up to 183 kt (339 km/h) over the ground.",
      );

      expect(texts).toContain("Flown in the C182, DA20, C172 and DA40,");
      expect(texts).toContain("at up to 183 kt (339 km/h) over the ground.");
    });

    it("break where two lines come out even without a comma", () => {
      const texts = noted(
        "A sentence of words that has no comma in it and so breaks evenly",
      );

      expect(texts).toContain("A sentence of words that has no");
      expect(texts).toContain("comma in it and so breaks evenly");
    });

    it("never break within a name", () => {
      const texts = noted(
        "Longest flight: Halle-Oppin to M.\u00a0R.\u00a0Štefánik, 328.7 nm in 2 h 55 min.",
      );

      expect(texts).toContain("Longest flight: Halle-Oppin to");
      expect(texts).toContain(
        "M.\u00a0R.\u00a0Štefánik, 328.7 nm in 2 h 55 min.",
      );
    });

    it("fill line after line where they take more than two", () => {
      const texts = noted(
        "One two three four five six seven eight nine ten, eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.",
      );

      expect(texts).toContain("One two three four five six seven eight");
      expect(texts).toContain("nine ten, eleven twelve thirteen fourteen");
      expect(texts).toContain("fifteen sixteen seventeen eighteen nineteen");
      expect(texts).toContain("twenty.");
    });
  });

  describe("cover", () => {
    const assetsOf = (parts: Partial<StoryAssets>): StoryAssets => ({
      flags: new Map(),
      tiles: new Map(),
      elevation: new Map(),
      ...parts,
    });
    const tilesOf = (story: Story, name: string): Map<string, ImageBitmap> =>
      new Map(coverTiles(story).map((tile) => [tileKey(tile), picture(name)]));

    it("names the airports by their codes, the home base in its box", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "cover"));

      const texts = recorder.texts();
      expect(texts).toContain("EDAQ");
      expect(texts).toContain("LJPZ");
      expect(texts).toContain("LOWS");
      // An airport without a code has its dot alone
      expect(texts).not.toContain("Grass strip");
      const dots = recorder.calls("arc").filter(([, , radius]) => radius === 8);
      expect(dots).toHaveLength(6);
      // No ground, so nobody to credit for it
      expect(texts.join(" ")).not.toContain("Imagery");
      expect(texts.join(" ")).not.toContain("Elevation");
    });

    it("shows no airport that it has no room to name", () => {
      const recorder = recordCanvas();
      // A dozen fields around the home base, closer than codes have room
      const crowd = Array.from({ length: 12 }, (_, index) =>
        airport(
          "EDX" + String.fromCharCode(65 + index),
          "Field " + index,
          HALLE.lat + 0.45 * Math.sin((index * Math.PI) / 6),
          HALLE.lon + 0.7 * Math.cos((index * Math.PI) / 6),
        ),
      );
      const all = [...AIRPORTS.filter((entry) => entry.code), ...crowd];
      const story = storyOf({
        stats: statsOf({ airport_names: all.map(({ name }) => name) }),
        airports: new Map(all.map((entry) => [entry.name, entry])),
      });

      paintSlide(story, slideOf(story, "cover"));

      const codes = recorder
        .texts()
        .filter((text) => /^[A-Z]{4}$/.test(text) && text !== "EDAQ");
      const dots = recorder.calls("arc").filter(([, , radius]) => radius === 8);
      expect(dots).toHaveLength(codes.length);
      expect(new Set(codes).size).toBe(codes.length);
      // Those far from the others are all there, of the crowd only some
      for (const code of ["LOWS", "LJPZ", "EDXX"])
        expect(codes).toContain(code);
      expect(codes.length).toBeLessThan(all.length - 1);
      expect(codes.length).toBeGreaterThan(5);
    });

    it("lies on the imagery and its relief, and credits both", () => {
      const story = storyOf();
      recordCanvas();
      const tiles = tilesOf(story, "imagery");
      const elevation = tilesOf(story, "elevation");
      const recorder = recordCanvas({ pixels: hills });

      paintSlide(
        story,
        slideOf(story, "cover"),
        assetsOf({ tiles, elevation }),
      );

      const drawn = recorder.calls("drawImage").map(([image]) => image);
      for (const image of [...tiles.values(), ...elevation.values()]) {
        expect(drawn).toContain(image);
      }
      // The relief is one picture of the tiles, lit from the north-west
      const lit = recorder.calls("putImageData")[0]?.[0] as ImageData;
      expect(lit.width % 256).toBe(0);
      const alpha = Array.from(
        { length: lit.width * lit.height },
        (_, at) => lit.data[4 * at + 3] ?? 0,
      );
      // Level where no tile is and under the sea, light and shade elsewhere
      expect(alpha[20 * lit.width + 20]).toBe(0);
      expect(alpha[100 * lit.width + 100]).toBe(0);
      const land = alpha.filter((_, at) => at % lit.width > lit.width / 2 + 2);
      expect(land.some((value) => value > 0)).toBe(true);
      const white = lit.data.filter((value, at) => at % 4 === 0 && value);
      expect(white.length).toBeGreaterThan(0);
      expect(white.length).toBeLessThan(alpha.length);
      const texts = recorder.texts().join(" | ");
      expect(texts).toContain("Imagery: EOxCloudless");
      expect(texts).toContain(
        "Copernicus Sentinel data 2024, CC BY-NC-SA 4.0.",
      );
      expect(texts).toContain("Elevation: Terrain Tiles (Mapzen and others)");
    });

    it("lays the relief from pixel to pixel, no strip over another", () => {
      const story = storyOf();
      recordCanvas();
      const elevation = tilesOf(story, "elevation");
      const recorder = recordCanvas({ pixels: hills });

      paintSlide(story, slideOf(story, "cover"), assetsOf({ elevation }));

      const strips = recorder
        .calls("drawImage")
        .filter((args) => args.length === 9)
        .map((args) => args.slice(1) as number[]);
      expect(strips.length).toBe(32 * elevation.size);
      const rows = new Map<number, number>();
      for (const [left, , , , x, y, width, height] of strips) {
        for (const at of [x, y, width, height]) {
          expect(Number.isInteger(at)).toBe(true);
        }
        // The strips of one column of tiles, from north to south
        expect(y).toBeGreaterThanOrEqual(rows.get(left!) ?? -Infinity);
        rows.set(left!, y! + height!);
      }
    });

    it("keeps the box of the home base on the slide", () => {
      for (const home of [HALLE, SALZBURG]) {
        for (const lon of [-4, 4]) {
          const recorder = recordCanvas();
          const other = airport("EDZZ", "Other", home.lat, home.lon + lon);
          const story = storyOf({
            paths: [{ id: 1 }],
            segments: leg(1, home, other, 3000),
            homeBase: home.name,
            stats: statsOf({ airport_names: [home.name, other.name] }),
            airports: new Map([home, other].map((one) => [one.name, one])),
          });

          paintSlide(story, slideOf(story, "cover"));

          const box = recorder
            .calls("roundRect")
            .find(([, , , height]) => height === 58) as number[];
          expect(box[0]).toBeGreaterThanOrEqual(24);
          expect(box[0]! + box[2]!).toBeLessThanOrEqual(STORY_WIDTH - 24);
        }
      }
    });

    it("draws flights around the world off one side and on at the other", () => {
      const TOKYO = airport("RJTT", "Tokyo", 35.55, 139.78, "JP");
      const ANGELES = airport("KLAX", "Los Angeles", 33.94, -118.4, "US");
      // Over the Pacific, a fix every 5 degrees
      const pacific = Array.from({ length: 20 }, (_, step) => {
        const at = (index: number): [number, number] => {
          const lon = TOKYO.lon + (101.8 * index) / 20;
          return [35, lon > 180 ? lon - 360 : lon];
        };
        return {
          path_id: 2,
          coords: [at(step), at(step + 1)] as [
            [number, number],
            [number, number],
          ],
          altitude_ft: 36000,
          groundspeed_knots: 480,
        };
      });
      const story = storyOf({
        paths: [{ id: 1 }, { id: 2 }, { id: 3 }],
        segments: [
          ...leg(1, HALLE, TOKYO, 36000),
          ...pacific,
          ...leg(3, ANGELES, HALLE, 36000),
        ],
        stats: statsOf({
          airport_names: [HALLE.name, TOKYO.name, ANGELES.name],
        }),
        airports: new Map(
          [HALLE, TOKYO, ANGELES].map((entry) => [entry.name, entry]),
        ),
      });
      recordCanvas();
      const tiles = tilesOf(story, "imagery");

      for (const id of ["cover", "destinations"] as const) {
        const recorder = recordCanvas();
        paintSlide(story, slideOf(story, id), assetsOf({ tiles }));

        // No line of it goes from side to side
        for (const { calls } of recorder.contexts) {
          let x = NaN;
          for (const [name, to] of calls) {
            if (name === "lineTo") {
              expect(Math.abs(Number(to) - x)).toBeLessThan(STORY_WIDTH / 2);
            }
            if (name === "lineTo" || name === "moveTo") x = Number(to);
          }
        }
        // Nor is a tile drawn over the others
        const [zoom] = [...tiles.keys()][0]!.split("/").map(Number);
        for (const args of recorder.calls("drawImage")) {
          if (args.length !== 9) continue;
          const width = Number(args[7]);
          expect(width).toBeGreaterThan(0);
          expect(width).toBeLessThan((3 * STORY_WIDTH) / 2 ** zoom!);
        }
      }
    });

    it("credits only what arrived", () => {
      const story = storyOf();
      recordCanvas();
      const tiles = tilesOf(story, "imagery");
      const elevation = tilesOf(story, "elevation");

      const imagery = recordCanvas();
      paintSlide(story, slideOf(story, "cover"), assetsOf({ tiles }));
      expect(imagery.texts().join(" ")).toContain("Imagery: EOxCloudless");
      expect(imagery.texts().join(" ")).not.toContain("Elevation");
      expect(imagery.calls("putImageData")).toHaveLength(1);

      const relief = recordCanvas({ pixels: hills });
      paintSlide(story, slideOf(story, "cover"), assetsOf({ elevation }));
      expect(relief.texts().join(" ")).not.toContain("Imagery");
      expect(relief.texts().join(" ")).toContain("Elevation");
    });

    it("has a flag on a pin for every country that has one", () => {
      const recorder = recordCanvas();
      const story = storyOf();
      const flags = new Map([
        ["DE", picture("de")],
        ["SI", picture("si")],
      ]);

      paintSlide(story, slideOf(story, "cover"), assetsOf({ flags }));

      const drawn = recorder
        .calls("drawImage")
        .filter(([image]) => [...flags.values()].includes(image as never));
      expect(drawn).toHaveLength(2);
      for (const [, , , width, height] of drawn) {
        expect([width, height]).toEqual([64, 48]);
      }
      // Each within the slide
      for (const [, left, upper] of drawn as [unknown, number, number][]) {
        expect(left).toBeGreaterThanOrEqual(24);
        expect(left + 64).toBeLessThanOrEqual(STORY_WIDTH - 24);
        expect(upper).toBeGreaterThan(250);
      }
    });

    it("has no pin for a flag of a country without an airport", () => {
      const recorder = recordCanvas();
      const story = { ...storyOf(), countries: ["FR"], home: null };
      const flags = new Map([["FR", picture("fr")]]);

      paintSlide(story, slideOf(story, "cover"), assetsOf({ flags }));

      expect(
        recorder
          .calls("drawImage")
          .filter(([image]) => image === flags.get("FR")),
      ).toEqual([]);
    });
  });

  describe("distance", () => {
    it("names the home base and the city the distance reaches", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "distance"));

      expect(recorder.texts()).toContain("Halle-Oppin");
      expect(recorder.texts()).toContain("London");
    });

    it("heads east without a city, and names no home it has not", () => {
      const recorder = recordCanvas();
      const story = storyOf({
        homeBase: null,
        stats: statsOf({ total_distance_km: 150 }),
      });

      paintSlide(story, slideOf(story, "distance"));

      expect(recorder.texts()).not.toContain("Halle-Oppin");
      expect(recorder.texts().join(" ")).toContain(
        "As one line over the globe, heading east",
      );
    });

    it("ends behind the globe without a dot there", () => {
      const near = recordCanvas();
      const short = storyOf({ stats: statsOf({ total_distance_km: 9000 }) });
      paintSlide(short, slideOf(short, "distance"));
      const far = recordCanvas();
      // Three quarters around the Earth: the end is on its far side
      const long = storyOf({ stats: statsOf({ total_distance_km: 30000 }) });
      paintSlide(long, slideOf(long, "distance"));

      const dots = (recorder: typeof near): number =>
        recorder.calls("arc").filter(([, , radius]) => radius === 13).length;
      expect(dots(near)).toBe(2);
      expect(dots(far)).toBe(1);
    });
  });

  describe("destinations", () => {
    it("names every airport, and the country of those abroad", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "destinations"));

      const texts = recorder.texts();
      for (const name of [
        "Halle-Oppin",
        "Dessau",
        "Magdeburg City",
        "Salzburg",
        "Portorož",
        "Grass strip",
      ]) {
        expect(texts, name).toContain(name);
      }
      // A long name in lines of its own
      expect(texts.join(" ")).toContain("Sankt Michaelisdonn an der Unterelbe");
      expect(texts).not.toContain("Sankt Michaelisdonn an der Unterelbe");
      // Countries are spaced out, letter by letter: the home base's, and
      // those of the airports abroad
      const glyphs = texts.join("");
      expect(glyphs.split("GERMANY")).toHaveLength(2);
      expect(glyphs).toContain("AUSTRIA");
      expect(glyphs).toContain("SLOVENIA");
    });

    it("keeps the names apart and on the slide", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "destinations"));

      const places = recorder
        .calls("fillText")
        .filter(([text]) =>
          ["Dessau", "Magdeburg City", "Salzburg", "Portorož"].includes(
            String(text),
          ),
        ) as [string, number, number][];
      for (const [text, x, y] of places) {
        expect(x, text).toBeGreaterThan(0);
        expect(x, text).toBeLessThan(STORY_WIDTH);
        expect(y, text).toBeGreaterThan(250);
        expect(y, text).toBeLessThan(1760);
      }
      const seats = places.map(
        ([, x, y]) => `${Math.round(x)},${Math.round(y)}`,
      );
      expect(new Set(seats).size).toBe(places.length);
    });
  });

  describe("on both sides of the 180th meridian", () => {
    const NADI = airport("NFFN", "Nadi", -17.76, 177.44, "FJ");
    const APIA = airport("NSFA", "Apia", -13.83, -172.01, "WS");
    /** Nadi to Apia the short way, east over the meridian */
    const over = Array.from({ length: 20 }, (_, step) => {
      const at = (index: number): [number, number] => {
        const lon = NADI.lon + (10.55 * index) / 20;
        return [
          NADI.lat + ((APIA.lat - NADI.lat) * index) / 20,
          lon > 180 ? lon - 360 : lon,
        ];
      };
      return {
        path_id: 7,
        coords: [at(step), at(step + 1)] as [
          [number, number],
          [number, number],
        ],
        altitude_ft: 6000,
        groundspeed_knots: 120,
      };
    });
    const pacific = (): Story =>
      storyOf({
        stats: statsOf({ airport_names: [NADI.name, APIA.name] }),
        paths: [{ id: 7, start_airport: NADI.name, end_airport: APIA.name }],
        segments: over,
        airports: new Map([NADI, APIA].map((entry) => [entry.name, entry])),
        homeBase: NADI.name,
      });

    it.each(["cover", "destinations"] as const)(
      "the %s shows the two as neighbours, not a world apart",
      (id) => {
        const recorder = recordCanvas();
        const story = pacific();

        paintSlide(story, slideOf(story, id));

        const dots = (recorder.contexts[0]?.calls ?? []).filter(
          ([name]) => name === "arc",
        ) as [string, number, number][];
        expect(dots.length).toBeGreaterThanOrEqual(2);
        for (const [, x, y] of dots) {
          expect(x).toBeGreaterThan(0);
          expect(x).toBeLessThan(STORY_WIDTH);
          expect(y).toBeGreaterThan(250);
        }
        // Four degrees of latitude take a good part of the slide, as they
        // would not on a map of the whole world
        const heights = dots.map(([, , y]) => y);
        expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(
          id === "cover" ? 60 : 200,
        );
      },
    );

    it("shows a map of half the world the same, whichever flight is first", () => {
      const far = airport("KLAX", "Los Angeles", 33.94, -118.4, "US");
      const flights = [
        leg(1, HALLE, far, 30000),
        leg(2, HALLE, NADI, 30000),
        leg(3, HALLE, DESSAU, 2000),
      ];
      const dotsOf = (order: number[]): string[] => {
        const recorder = recordCanvas();
        const places = [HALLE, far, NADI, DESSAU];
        const story = storyOf({
          stats: statsOf({ airport_names: places.map(({ name }) => name) }),
          paths: order.map((id) => ({
            id,
            start_airport: HALLE.name,
            end_airport: [far, NADI, DESSAU][id - 1]!.name,
          })),
          segments: order.flatMap((id) => flights[id - 1]!),
          airports: new Map(places.map((entry) => [entry.name, entry])),
        });
        paintSlide(story, slideOf(story, "destinations"));
        return (recorder.contexts[0]?.calls ?? [])
          .filter(([name]) => name === "arc")
          .map(
            ([, x, y]) => `${Math.round(Number(x))},${Math.round(Number(y))}`,
          )
          .sort();
      };

      const inOrder = dotsOf([1, 2, 3]);
      expect(inOrder.length).toBeGreaterThanOrEqual(3);
      expect(dotsOf([2, 1, 3])).toEqual(inOrder);
      expect(dotsOf([3, 2, 1])).toEqual(inOrder);
    });

    it("asks for the tiles on both sides of it", () => {
      recordCanvas();

      const columns = coverTiles(pacific()).map(([zoom, column]) =>
        column >= 2 ** zoom ? "east" : "west",
      );

      expect(new Set(columns)).toEqual(new Set(["west", "east"]));
    });
  });

  describe("destinations at one place", () => {
    it("are fitted as if they were some way apart", () => {
      const TWIN: Airport = { ...HALLE, name: "EDXQ Halle Twin", code: "EDXQ" };
      const recorder = recordCanvas();
      const story = storyOf({
        stats: statsOf({ airport_names: [HALLE.name, TWIN.name] }),
        airports: new Map([HALLE, TWIN].map((entry) => [entry.name, entry])),
        paths: [PATHS[4]!],
        segments: circuit(5),
      });

      paintSlide(story, slideOf(story, "destinations"));

      // The circuit, four kilometres across, is on the slide and not a
      // burst of rays through it
      const [, ...scratch] = recorder.contexts;
      const strokes = scratch.flatMap(({ calls }) =>
        calls.filter(([name]) => name === "lineTo"),
      ) as [string, number, number][];
      expect(strokes.length).toBeGreaterThan(8);
      for (const [, x, y] of strokes) {
        expect(x).toBeGreaterThan(-STORY_WIDTH);
        expect(x).toBeLessThan(2 * STORY_WIDTH);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(STORY_HEIGHT);
      }
    });

    it("lays the names of a hundred airports out in fewer orders", () => {
      const many = Array.from({ length: 100 }, (_, index) =>
        airport(
          `E${String(index).padStart(3, "0")}`,
          `Field ${index}`,
          49 + (index % 10) * 0.4,
          9 + Math.floor(index / 10) * 0.6,
        ),
      );
      const recorder = recordCanvas();
      const story = storyOf({
        stats: statsOf({
          airport_names: [HALLE.name, ...many.map(({ name }) => name)],
        }),
        airports: new Map([HALLE, ...many].map((entry) => [entry.name, entry])),
      });
      const began = performance.now();

      paintSlide(story, slideOf(story, "destinations"));

      // Seconds in every order (see NAMES_IN_EVERY_ORDER); the names that
      // found room are there all the same
      expect(performance.now() - began).toBeLessThan(4000);
      const named = recorder.texts().filter((text) => /^Field \d+$/.test(text));
      expect(named.length).toBeGreaterThan(20);
      expect(new Set(named).size).toBe(named.length);
    });
  });

  describe("climb", () => {
    it("shows the highest flight over its terrain, between its airports", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "climb"));

      const texts = recorder.texts();
      expect(texts.join("")).toContain("THE HIGHEST FLIGHT");
      expect(texts).toContain("11,500 ft");
      expect(texts).toContain("terrain");
      expect(texts).toContain("EDAQ");
      expect(texts).toContain("LJPZ");
      expect(texts).toContain("10,000 ft");
      // Not where the flight comes down through the words
      expect(texts).not.toContain("5,000 ft");
      expect(texts.some((text) => / nm$/.test(text))).toBe(true);
    });

    it("says take-off and landing where it knows no airport", () => {
      const recorder = recordCanvas();
      const story = storyOf({
        paths: [{ id: 2, max_altitude_ft: 2500 }],
        segments: leg(2, HALLE, DESSAU, 2500),
        stats: statsOf({ max_altitude_ft: 2500 }),
      });

      paintSlide(story, slideOf(story, "climb"));

      const texts = recorder.texts();
      expect(texts).toContain("Take-off");
      expect(texts).toContain("Landing");
      expect(texts).toContain("2,500 ft");
      // No ground under the flight, so none to name
      expect(texts).not.toContain("terrain");
    });

    it("keeps the names of airports without a code apart, and off the scale", () => {
      const recorder = recordCanvas();
      const [from, to]: [Airport, Airport] = [
        {
          name: "Hof Meierwiese Segelfluggelände Hinterwald",
          lat: 51,
          lon: 11,
        },
        {
          name: "Flugplatz Schwäbisch Hall Weckrieden am Berg",
          lat: 49,
          lon: 9,
        },
      ];
      const story = storyOf({
        paths: [{ id: 1, start_airport: from.name, end_airport: to.name }],
        segments: leg(1, from, to, 5000),
        stats: statsOf({ airport_names: [from.name, to.name] }),
        airports: new Map([from, to].map((entry) => [entry.name, entry])),
        homeBase: from.name,
      });

      paintSlide(story, slideOf(story, "climb"));

      // What stands on the row of the axis, by the size it was set in
      let size = 0;
      const row: [left: number, right: number][] = [];
      for (const [name, text, x, y] of recorder.contexts[0]!.calls) {
        if (name === "font=") size = parseFloat(String(text).split(" ")[1]!);
        if (name === "fillText" && y === 1670) {
          row.push([Number(x), Number(x) + String(text).length * size * 0.5]);
        }
      }
      expect(row.length).toBeGreaterThanOrEqual(2);
      row.sort((a, b) => a[0] - b[0]);
      row.slice(1).forEach(([left], index) => {
        expect(left).toBeGreaterThan(row[index]![1]);
      });
    });

    it("leaves the terrain unnamed where the flight is close over it", () => {
      const recorder = recordCanvas();
      const story = storyOf({
        paths: [PATHS[0]!],
        segments: leg(
          1,
          HALLE,
          PORTOROZ,
          11500,
          (share) => 400 + 10900 * Math.sin(Math.PI * share),
        ),
      });

      paintSlide(story, slideOf(story, "climb"));

      expect(recorder.texts()).not.toContain("terrain");
    });

    it("draws nothing of a story without a highest flight", () => {
      const recorder = recordCanvas();
      const story = { ...storyOf(), highest: null };

      paintSlide(story, slideOf(story, "climb"));

      expect(recorder.texts()).not.toContain("11,500 ft");
    });
  });

  describe("landings", () => {
    it("draws what was flown near the home base, and nothing further", () => {
      const recorder = recordCanvas();
      const story = storyOf();

      paintSlide(story, slideOf(story, "landings"));

      // The heat of the circuits is stroked on a canvas of its own
      const [, ...scratch] = recorder.contexts;
      const strokes = scratch.flatMap(({ calls }) =>
        calls.filter(([name]) => name === "lineTo"),
      ) as [string, number, number][];
      expect(strokes.length).toBeGreaterThan(16);
      // Portorož is 700 km away: nothing of it is anywhere near the slide
      for (const [, x, y] of strokes) {
        expect(Math.abs(x - STORY_WIDTH / 2)).toBeLessThan(3000);
        expect(Math.abs(y - 1340)).toBeLessThan(3000);
      }
      expect(recorder.texts().join(" ")).toContain(
        "Halle-Oppin, with 71% of its landings on runway 29",
      );
    });

    /** The lines the circuits are drawn with */
    const circuits = (story: Story): unknown[][] => {
      const recorder = recordCanvas();
      paintSlide(story, slideOf(story, "landings"));
      const [, ...scratch] = recorder.contexts;
      return scratch.flatMap(({ calls }) =>
        calls.filter(([name]) => name === "lineTo" || name === "moveTo"),
      );
    };

    it("stands a flight from a lower field on the ground of the home base", () => {
      // In from 70 km west, down to the home base at 1,500 ft
      const arrival = (fromFt: number): Story => {
        const steps = 60;
        const at = (step: number): [number, number] => [
          HALLE.lat,
          HALLE.lon - 1 + step / steps,
        ];
        const segments = Array.from({ length: steps }, (_, step) => ({
          path_id: 9,
          coords: [at(step), at(step + 1)] as [
            [number, number],
            [number, number],
          ],
          // The cruise from half way on, the same whatever it began at
          altitude_ft:
            step < steps / 2
              ? fromFt + ((5000 - fromFt) * step) / (steps / 2)
              : 5000 - (3500 * (step - steps / 2)) / (steps / 2),
          groundspeed_knots: 100,
        }));
        return storyOf({ paths: [{ id: 9 }], segments });
      };

      const fromTheSea = circuits(arrival(0));

      expect(fromTheSea.length).toBeGreaterThan(10);
      expect(fromTheSea).toEqual(circuits(arrival(1500)));
    });

    it("leaves out what only passed high overhead", () => {
      // East to west over the home base at 9,000 ft
      const steps = 40;
      const at = (step: number): [number, number] => [
        HALLE.lat + 0.01,
        HALLE.lon + 0.5 - step / steps,
      ];
      const overhead = Array.from({ length: steps }, (_, step) => ({
        path_id: 8,
        coords: [at(step), at(step + 1)] as [
          [number, number],
          [number, number],
        ],
        altitude_ft: 9000,
        groundspeed_knots: 140,
      }));
      const local = {
        paths: [PATHS[4]!, PATHS[1]!],
        segments: [...circuit(5), ...leg(2, HALLE, DESSAU, 2500)],
      };

      const alone = circuits(storyOf(local));

      expect(alone.length).toBeGreaterThan(10);
      expect(
        circuits(
          storyOf({
            paths: [...local.paths, { id: 8 }],
            segments: [...local.segments, ...overhead],
          }),
        ),
      ).toEqual(alone);
    });

    it("leaves out a fix the recorder jumped to and back from", () => {
      // Past the home base in a straight line, a fix every 300 m
      const pass = (spike: boolean): Story => {
        const fixes = Array.from({ length: 21 }, (_, index) => index).filter(
          (index) => spike || index !== 10,
        );
        const at = (index: number): [number, number] => [
          HALLE.lat + (index === 10 ? 0.0054 : 0),
          HALLE.lon + (index - 10) * 0.0043,
        ];
        const segments = fixes.slice(1).map((fix, index) => ({
          path_id: 9,
          coords: [at(fixes[index] ?? 0), at(fix)] as [
            [number, number],
            [number, number],
          ],
          altitude_ft: 1500,
          groundspeed_knots: 100,
        }));
        return storyOf({ paths: [{ id: 9 }], segments });
      };
      const drawn = (story: Story): unknown[][] => {
        const recorder = recordCanvas();
        paintSlide(story, slideOf(story, "landings"));
        const [, ...scratch] = recorder.contexts;
        return scratch.flatMap(({ calls }) =>
          calls.filter(([name]) => name === "lineTo" || name === "moveTo"),
        );
      };

      const spiked = drawn(pass(true));

      expect(spiked.length).toBeGreaterThan(20);
      expect(spiked).toEqual(drawn(pass(false)));
    });

    it("rounds the corners of a turn", () => {
      // East, then north: a right angle at one fix
      const at = (index: number): [number, number] =>
        index < 5
          ? [HALLE.lat, HALLE.lon + (index - 4) * 0.01]
          : [HALLE.lat + (index - 4) * 0.006, HALLE.lon];
      const segments = Array.from({ length: 8 }, (_, index) => ({
        path_id: 9,
        coords: [at(index), at(index + 1)] as [
          [number, number],
          [number, number],
        ],
        altitude_ft: 1500,
        groundspeed_knots: 100,
      }));
      const story = storyOf({ paths: [{ id: 9 }], segments });
      const recorder = recordCanvas();

      paintSlide(story, slideOf(story, "landings"));

      // Nine fixes are thirty-six points once their corners are cut twice,
      // in every stroke of the heat
      const [, ...scratch] = recorder.contexts;
      const strokes = scratch.flatMap(({ calls }) =>
        calls.filter(([name]) => name === "lineTo"),
      );
      const starts = scratch.flatMap(({ calls }) =>
        calls.filter(([name]) => name === "moveTo"),
      );
      expect(starts.length).toBeGreaterThan(0);
      expect(strokes).toHaveLength(starts.length * 35);
    });

    it("draws the ground alone without a home base to fly around", () => {
      const recorder = recordCanvas();
      const story = { ...storyOf(), origin: null, flights: [] };

      const canvas = paintSlide(story, slideOf(story, "landings"));

      expect(canvas).not.toBeNull();
      expect(recorder.calls("stroke").length).toBeGreaterThan(20);
    });
  });
});

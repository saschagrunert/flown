/**
 * The direction of the two films of the story: how fast the flights are
 * played, where the camera goes and how the light is laid on, second by
 * second. What they are of differs from year to year and from one home
 * base to the next, so each film ends on a view that is fitted to its
 * flights, and everything before is measured from that view.
 *
 * Lengths are kilometres on the plane around the home base (FilmPlane in
 * filmTracks.ts), angles are degrees, and a picture is FILM_WIDTH by
 * FILM_HEIGHT pixels.
 */
import { DEGREES_TO_RADIANS } from "../utils/geometry";
import { FILM_POINT } from "./filmTracks";

export const FILM_WIDTH = 1080;
export const FILM_HEIGHT = 1920;
/**
 * The last of them hold the final picture, for its figures to be read; the
 * opening on the globe comes before the first
 */
export const FILM_SECONDS = 19;
export const FILM_FPS = 30;

type Point = [x: number, y: number, z: number];

/** Where the camera is at a moment, and what it looks at */
export interface FilmView {
  /** Kilometres from the camera to `at` */
  distance: number;
  /** From straight down, and clockwise from the north */
  pitch: number;
  bearing: number;
  at: Point;
  /** Moves the picture up by this part of its half, without a turn */
  shift: number;
}

/** A view worked out for the graphics card: its matrix, column by column */
export interface FilmCamera {
  matrix: Float32Array;
  eye: Point;
  at: Point;
  distance: number;
  /**
   * The way from the eye through the middle of the picture, and what to add
   * to it for one through its right and through its upper edge
   */
  ray: [middle: Point, right: Point, up: Point];
}

/** What a film is made with; see yearShot and homeShot */
export interface FilmShot {
  /** How long it is */
  seconds: number;
  /** How much of the globe shows at a second, from 1 to 0 for the ground */
  globe: (t: number) => number;
  /** How far the terrain has risen by then, from 0 to 1 */
  rise: (t: number) => number;
  /** How far the ground is still bent onto the globe, from 1 to 0 for flat */
  bend: (t: number) => number;
  /** How much higher than it is everything stands */
  lift: number;
  /** The height of the home base, as lifted (km): the terrain rises from it */
  base: number;
  /** Vertical field of view */
  fov: number;
  /** The seconds of the clock after which a trail has faded */
  fade: number;
  /** The view a line is as wide in as `line` says, in kilometres away */
  near: number;
  /** Pixels a line is wide, and how strong each part of a flight is drawn */
  line: number;
  heat: number;
  trail: number;
  curtain: number;
  shadow: number;
  /** The name of the home base comes from the first to the second */
  opens: readonly [comes: number, there: number];
  /** When the words of the start go: from, to; none without */
  title?: readonly [number, number];
  /** When those of the end come: from, to, and until its figure is counted */
  card: readonly [number, number, number];
  /** From where on a line fades with its distance from home, and to where */
  reach: readonly [number, number];
  /** Per flight: the second of the clock it sets off at */
  starts: number[];
  /** Seconds of the clock at the second `t` of the film */
  clock: (t: number) => number;
  view: (t: number) => FilmView;
  /** The view it ends on */
  end: FilmView;
}

const clamp = (value: number, low = 0, high = 1): number =>
  Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, part: number): number =>
  from + (to - from) * part;
/** 0 before `from` and 1 after `to`, without a jolt at either */
export function ease(from: number, to: number, value: number): number {
  const part = clamp((value - from) / (to - from));
  return part * part * (3 - 2 * part);
}
/** As ease, but gentler still: for the camera, whose speed shows */
function glide(from: number, to: number, value: number): number {
  const part = clamp((value - from) / (to - from));
  return part ** 3 * (part * (6 * part - 15) + 10);
}

const minus = (a: Point, b: Point): Point => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
const dot = (a: Point, b: Point): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Point): Point => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** The camera of a view through a lens of `fov` */
export function filmCamera(view: FilmView, fov: number): FilmCamera {
  const { distance, at } = view;
  const pitch = view.pitch * DEGREES_TO_RADIANS;
  const bearing = view.bearing * DEGREES_TO_RADIANS;
  const eye: Point = [
    at[0] - distance * Math.sin(bearing) * Math.sin(pitch),
    at[1] - distance * Math.cos(bearing) * Math.sin(pitch),
    at[2] + distance * Math.cos(pitch),
  ];
  const back = unit(minus(eye, at));
  const right = unit(cross([0, 0, 1], back));
  const up = cross(back, right);
  const near = distance * 0.05;
  const far = distance * 6;
  const focal = 1 / Math.tan((fov * DEGREES_TO_RADIANS) / 2);
  const across = (focal * FILM_HEIGHT) / FILM_WIDTH;
  const depth = (far + near) / (near - far);
  const matrix = new Float32Array(16);
  const rows = [right, up, back].map((axis) => [...axis, -dot(axis, eye)]);
  for (let c = 0; c < 4; c++) {
    const [x, y, z] = [rows[0]![c]!, rows[1]![c]!, rows[2]![c]!];
    matrix[c * 4] = x * across;
    matrix[c * 4 + 1] = y * focal - view.shift * z;
    matrix[c * 4 + 2] =
      z * depth + (c === 3 ? (2 * far * near) / (near - far) : 0);
    matrix[c * 4 + 3] = -z;
  }
  const [middle, across1, up1] = [
    back.map((part, i) => -part - (up[i]! * view.shift) / focal),
    right.map((part) => part / across),
    up.map((part) => part / focal),
  ] as [Point, Point, Point];
  return { matrix, eye, at, distance, ray: [middle, across1, up1] };
}

/** The pixel a point is at, `z` as lifted; null for one behind the camera */
export function onFilm(
  { matrix: m, distance }: FilmCamera,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  const part = (row: number): number =>
    m[row]! * x + m[4 + row]! * y + m[8 + row]! * z + m[12 + row]!;
  const w = part(3);
  if (w < distance * 0.01) return null;
  return [
    ((1 + part(0) / w) * FILM_WIDTH) / 2,
    ((1 - part(1) / w) * FILM_HEIGHT) / 2,
  ];
}

/** The part of the last picture the flights fill, under its words */
interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** The part of the points beyond each side that may lie outside of it */
  strays: number;
}

/** So many of the points are measured, spread over all of them */
const MEASURED = 6000;
const FIT_ROUNDS = 12;

/**
 * `view` moved and drawn back until the points of `tracks` fill `frame`.
 * It looks at a height above the sea that is lifted as they are.
 * How large something looks depends on how far it is from the camera, so
 * each round measures them and corrects the one before.
 */
export function fitView(
  view: FilmView,
  tracks: readonly Float32Array[],
  frame: Frame,
  fov: number,
  liftAt: (distance: number) => number,
): FilmView {
  const total = tracks.reduce((sum, { length }) => sum + length, 0);
  const step = Math.max(1, Math.round(total / FILM_POINT / MEASURED));
  const sample: Point[] = [];
  for (const track of tracks) {
    for (let i = 0; i < track.length; i += step * FILM_POINT) {
      sample.push([track[i]!, track[i + 1]!, track[i + 2]!]);
    }
  }
  const bearing = view.bearing * DEGREES_TO_RADIANS;
  const [, , up] = view.at;
  let { distance, at } = view;
  for (let round = 0; round < FIT_ROUNDS; round++) {
    const lift = liftAt(distance);
    at = [at[0], at[1], up * lift];
    const camera = filmCamera({ ...view, distance, at }, fov);
    const spots = sample.map(([x, y, z]) => onFilm(camera, x, y, z * lift));
    const seen = spots.filter((spot) => spot !== null);
    // Too near for one of them to be in front of it
    if (seen.length < spots.length) {
      distance *= 2;
      continue;
    }
    const [left, right] = spread(
      seen.map(([x]) => x),
      frame.strays,
    );
    const [top, bottom] = spread(
      seen.map(([, y]) => y),
      frame.strays,
    );
    const km =
      (2 * Math.tan((fov * DEGREES_TO_RADIANS) / 2) * distance) / FILM_HEIGHT;
    const across = ((left + right - frame.left - frame.right) / 2) * km;
    const down =
      (((top + bottom - frame.top - frame.bottom) / 2) * km) /
      Math.cos(view.pitch * DEGREES_TO_RADIANS);
    at = [
      at[0] + across * Math.cos(bearing) - down * Math.sin(bearing),
      at[1] - across * Math.sin(bearing) - down * Math.cos(bearing),
      at[2],
    ];
    distance = Math.max(
      NEAREST_KM,
      distance *
        Math.max(
          (right - left) / (frame.right - frame.left),
          (bottom - top) / (frame.bottom - frame.top),
        ),
    );
  }
  return { ...view, distance, at: [at[0], at[1], up * liftAt(distance)] };
}

/** No film ends nearer than this, not even one of a single hop */
const NEAREST_KM = 8;

/** The least and the most of `values`, without the `strays` beyond each */
function spread(values: number[], strays: number): [number, number] {
  values.sort((a, b) => a - b);
  const last = values.length - 1;
  return [
    values[Math.round(strays * last)] ?? 0,
    values[Math.round((1 - strays) * last)] ?? 0,
  ];
}

/**
 * How much higher than it is everything stands in a film that ends this
 * far away: a circuit 3 times, a continent 11 times, over which a flight
 * would lie flat on the ground otherwise
 */
export const liftAt = (distance: number): number =>
  3.2 * (distance / 16.5) ** 0.254;

/**
 * How near the camera begins that ends at `distance`: 8 km from the home
 * base for the circuits, 270 km for a continent
 */
const openingOf = (distance: number): number => distance ** 0.73;

const YEAR_FOV = 34;
/** Drawn in full however far from home: no place on Earth is as far */
const EVERYWHERE = [1e5, 2e5] as const;
const YEAR_FRAME: Frame = {
  left: 50,
  right: 1040,
  top: 900,
  bottom: 1790,
  strays: 0,
};

/**
 * Every flight at once: the camera begins near the home base, from where
 * they all set off, and draws back as they spread, until the last picture
 * holds all of them. `tracks` begin at the home base's place on the plane
 * and `durations` are the seconds each of them takes.
 */
export function yearShot(
  tracks: readonly Float32Array[],
  durations: readonly number[],
  homeKm: number,
): FilmShot {
  const longest = Math.max(...durations);
  // From about as far as it takes: from 1000 km the first round put the
  // camera of a year of circuits beside them, and none brought it back
  let reach = 0;
  for (const track of tracks) {
    for (let i = 0; i < track.length; i += FILM_POINT) {
      reach = Math.max(reach, Math.hypot(track[i]!, track[i + 1]!));
    }
  }
  const end = fitView(
    {
      distance: Math.max(16, 4 * reach),
      pitch: 54,
      bearing: 6,
      at: [0, 0, homeKm],
      shift: -0.265,
    },
    tracks,
    YEAR_FRAME,
    YEAR_FOV,
    liftAt,
  );
  const near = Math.min(openingOf(end.distance), end.distance);
  const lift = liftAt(end.distance);
  return {
    ...GROUNDED,
    lift,
    base: homeKm * lift,
    fov: YEAR_FOV,
    fade: longest / 12,
    near: end.distance * 0.42,
    line: 6.5,
    // The more flights, the less of the light is each one's
    heat: clamp(0.3 * Math.sqrt(38 / tracks.length), 0.05, 0.4),
    trail: 0.8,
    curtain: clamp(0.018 * Math.sqrt(38 / tracks.length), 0.002, 0.03),
    shadow: 0.55,
    card: [12, 12.8, 13.4],
    reach: EVERYWHERE,
    starts: durations.map(() => 0),
    clock(t) {
      const part = clamp((t + 0.25) / 10.8);
      return longest * (0.72 * part + 0.28 * part * part);
    },
    view(t) {
      const part = ease(1.2, 11.5, t);
      const start = homeKm * lift + near * 0.01;
      return {
        distance: Math.exp(
          mix(Math.log(near), Math.log(end.distance), glide(-1.2, 12.6, t)),
        ),
        pitch: mix(66, end.pitch, ease(1, 13, t)),
        bearing: mix(-62, end.bearing, glide(-2, 14.5, t)),
        at: [
          mix(0, end.at[0], part),
          mix(0, end.at[1], part),
          mix(start, end.at[2], part),
        ],
        // Up with the flights as they spread, then down below the words
        shift: mix(
          mix(-0.02, 0.23, ease(3, 8, t)),
          end.shift,
          glide(9.3, 12.3, t),
        ),
      };
    },
    end,
  };
}

/** Seconds from the globe to where the flights set off */
export const OPENING_SECONDS = 2.5;
/** The camera falls from the first to the second, and settles as they do */
const FALL = [0.25, 3] as const;
/** It begins on the plain Earth, before the name of the home base comes */
const OPENS = [0.7, 1.4] as const;
/** So far away the globe is as wide as the picture, but for its margins */
const GLOBE_KM = 39000;
const GLOBE_VIEW = { pitch: 14, bearing: 0, shift: -0.33 };
/**
 * The ground takes the place of the globe between so many times the
 * distance the flights set off at: it is as large as they need it, and from
 * further off its edges would show
 */
const GLOBE_GONE = [1.6, 6] as const;

/**
 * `shot` after an opening on the whole Earth, from where the camera falls
 * down to the home base. The terrain rises as it gets there, and from then
 * on everything is as it is without.
 */
export function fromGlobe(shot: FilmShot): FilmShot {
  const later = (t: number): number => t - OPENING_SECONDS;
  const view = (t: number): FilmView => {
    const ground = shot.view(later(t));
    const up = 1 - glide(...FALL, t);
    return {
      distance: Math.exp(
        mix(Math.log(ground.distance), Math.log(GLOBE_KM), up),
      ),
      pitch: mix(ground.pitch, GLOBE_VIEW.pitch, up),
      bearing: mix(ground.bearing, GLOBE_VIEW.bearing, up),
      at: ground.at,
      shift: mix(ground.shift, GLOBE_VIEW.shift, up),
    };
  };
  const near = shot.view(0).distance;
  const [gone, whole] = GLOBE_GONE.map((times) => Math.log(near * times)) as [
    number,
    number,
  ];
  const globe = (t: number): number =>
    t >= OPENING_SECONDS ? 0 : ease(gone, whole, Math.log(view(t).distance));
  // From where the ground first shows, and from where only it does
  let first = 0;
  while (first < OPENING_SECONDS && globe(first) === 1) first += 0.05;
  let last = first;
  while (globe(last) > 0) last += 0.05;
  const [comes, there, counted] = shot.card;
  return {
    ...shot,
    seconds: shot.seconds + OPENING_SECONDS,
    globe,
    rise: (t) => ease(first, FALL[1], t),
    bend: (t) => 1 - ease(last, FALL[1], t),
    opens: OPENS,
    card: [
      comes + OPENING_SECONDS,
      there + OPENING_SECONDS,
      counted + OPENING_SECONDS,
    ],
    clock(t) {
      const second = shot.clock(later(t));
      // Before zero nothing has set off
      return second > 0 ? second : -1;
    },
    view,
  };
}

/** A film that begins over its ground */
const GROUNDED = {
  seconds: FILM_SECONDS,
  globe: () => 0,
  rise: () => 1,
  bend: () => 0,
  // There from the first picture on
  opens: [-1, 0],
} as const;

const HOME_FOV = 36;
/**
 * What was flown wide may leave the picture: it is of the pattern, which
 * most kept to
 */
const HOME_FRAME: Frame = {
  left: 120,
  right: 1015,
  top: 890,
  bottom: 1425,
  strays: 0.02,
};
/** The second of the film at which the last of them is flown */
const HOME_FLOWN = 11.35;
/** It opens on the apron until then: the first of them taxi out */
const HOME_TAXI = 3;
/** So many of them, one this long (s) after the other */
const TAXI_FIRST = 10;
const TAXI_GAP_S = 5;
/** The seconds of the clock the opening shows */
const TAXI_CLOCK_S = 75;
/** Between one setting off and the next after them, at most (s) */
const HOME_GAP_S = 45;
/** From the first of those to the last, at most (s) */
const HOME_SPAN_S = 500;
/** The opening is this near (km) */
const HOME_OPENING = 2.3;
/** and is of the first seconds of those it is of */
const APRON_S = 60;
/** An airplane begins to taxi this near the middle of the field (km) */
const TAXI_FIELD_KM = 2;
/** The long side of the pattern as it lies in the last picture */
const PATTERN_TURN = 41;

/** So near the airfield is its pattern, where too few rounds tell */
const PATTERN_KM = 5;
/** Fewer rounds than this are not a pattern to go by */
const PATTERN_ROUNDS = 3;
/** Departures and arrivals fade into the distance between these (km) */
const HOME_REACH = [6, 13] as const;

/** The points of `tracks` within PATTERN_KM of the home base */
const patternOf = (tracks: readonly Float32Array[]): Float32Array[] =>
  tracks.map((track) =>
    track.filter((_, i) => {
      const at = i - (i % FILM_POINT);
      return Math.hypot(track[at]!, track[at + 1]!) < PATTERN_KM;
    }),
  );

/**
 * The traffic at the home base. The film opens on the apron, where the
 * first airplanes taxi out and take off, and draws back as more and more
 * set off, until the whole pattern glows, with the ways in and out that
 * lead to it. Few are drawn brighter and wider, so that they carry the
 * picture as many do. The camera ends on the pattern, which is what the
 * `rounds` among the tracks flew.
 */
export function homeShot(
  tracks: readonly Float32Array[],
  durations: readonly number[],
  rounds: readonly Float32Array[],
  homeKm: number,
): FilmShot {
  const pattern = rounds.length < PATTERN_ROUNDS ? patternOf(tracks) : rounds;
  const count = tracks.length;
  const { starts, over, opening } = homeStarts(tracks, durations);
  const few = clamp((60 - count) / 50);
  const bearing = patternBearing(pattern);
  const end = fitView(
    {
      distance: 16,
      pitch: 57,
      bearing,
      at: [0, 0, homeKm],
      shift: -0.3,
    },
    pattern,
    HOME_FRAME,
    HOME_FOV,
    liftAt,
  );
  // The opening looks at where they taxi
  const apron = opening.flatMap((index) => until(tracks[index]!, APRON_S));
  const middle = (axis: 0 | 1): number =>
    apron.reduce((sum, point) => sum + point[axis], 0) /
    Math.max(1, apron.length);
  const [east, north] = [middle(0), middle(1)];
  // The clock runs slowly while they taxi, and then as fast as it takes
  const slow = TAXI_CLOCK_S / HOME_TAXI;
  const turn = 1.2;
  const fast =
    slow + (over - slow * HOME_FLOWN) / (HOME_FLOWN - HOME_TAXI - turn / 2);
  return {
    ...GROUNDED,
    lift: liftAt(end.distance),
    base: homeKm * liftAt(end.distance),
    fov: HOME_FOV,
    fade: 26,
    near: end.distance * 0.55,
    line: mix(4.6, 7, few),
    heat: clamp(4.7 / count, 0.026, 0.3),
    trail: mix(0.7, 0.9, few),
    curtain: mix(0.0012, 0.022, few * few),
    shadow: mix(0.05, 0.5, few),
    title: [1.6, 2.4],
    card: [11.9, 12.7, 13.4],
    reach: HOME_REACH,
    starts,
    clock(t) {
      const past = Math.max(0, t - HOME_TAXI);
      const part = Math.min(1, past / turn);
      const eased =
        turn * (part ** 3 - part ** 4 / 2) + Math.max(0, past - turn);
      return slow * t + (fast - slow) * eased;
    },
    view(t) {
      const back = glide(1.4, 12.5, t);
      return {
        distance: Math.exp(
          mix(
            Math.log(Math.min(HOME_OPENING, end.distance)),
            Math.log(end.distance),
            back,
          ),
        ),
        pitch: mix(62, end.pitch, back),
        bearing: mix(bearing - 78, bearing, ease(-3, 16.5, t)),
        at: [
          mix(east, end.at[0], back),
          mix(north, end.at[1], back),
          end.at[2],
        ],
        shift: mix(
          mix(-0.3, 0.1, ease(2, 6, t)),
          end.shift,
          glide(8.6, 12.2, t),
        ),
      };
    },
    end,
  };
}

/** In its first seconds an airplane that taxies gets no further (km) */
const TAXI_START_S = 20;
const TAXI_START_KM = 0.3;

/** The points of `track` until it is `seconds` old */
function until(track: Float32Array, seconds: number): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < track.length; i += FILM_POINT) {
    points.push([track[i]!, track[i + 1]!, track[i + 2]!]);
    if (track[i + 3]! >= seconds) break;
  }
  return points;
}

/** Whether a track begins with an airplane that taxies at the field */
function taxies(track: Float32Array): boolean {
  const points = until(track, TAXI_START_S);
  const [first, last] = [points[0]!, points.at(-1)!];
  return (
    Math.hypot(first[0], first[1]) < TAXI_FIELD_KM &&
    Math.hypot(last[0] - first[0], last[1] - first[1]) < TAXI_START_KM
  );
}

/**
 * When each of the traffic sets off, and when the last of it is over: some
 * that begin at the field first, in the opening, and the others after
 * them, closer together the more there are
 */
function homeStarts(
  tracks: readonly Float32Array[],
  durations: readonly number[],
): { starts: number[]; over: number; opening: number[] } {
  const count = tracks.length;
  const opening = tracks
    .flatMap((track, index) => (taxies(track) ? [index] : []))
    .slice(0, TAXI_FIRST);
  const others = tracks.flatMap((_, index) =>
    opening.includes(index) ? [] : [index],
  );
  const from = Math.min(TAXI_CLOCK_S, opening.length * TAXI_GAP_S);
  const span = Math.min(HOME_SPAN_S, HOME_GAP_S * others.length);
  const sorted = [...durations].sort((a, b) => a - b);
  const over = Math.max(
    // Not before the clock may run faster than it did in the opening
    (TAXI_CLOCK_S / HOME_TAXI) * HOME_FLOWN,
    from + span + (sorted[count >> 1] ?? 0),
    sorted[count - 1] ?? 0,
  );
  const starts = new Array<number>(count).fill(0);
  opening.forEach((index, order) => (starts[index] = order * TAXI_GAP_S));
  others.forEach((index, order) => {
    const part = ((order + 1) / others.length) ** (count > 20 ? 0.8 : 1);
    starts[index] = Math.max(
      0,
      Math.min(from + span * part, over - durations[index]!),
    );
  });
  return { starts, over, opening };
}

/**
 * The bearing the pattern is seen from at the end: across its long side at
 * a slant, wherever its runway points, and with the airfield on the right
 */
function patternBearing(tracks: readonly Float32Array[]): number {
  let [n, x, y, xx, yy, xy] = [0, 0, 0, 0, 0, 0];
  for (const track of tracks) {
    for (let i = 0; i < track.length; i += FILM_POINT) {
      const [east, north] = [track[i]!, track[i + 1]!];
      n++;
      x += east;
      y += north;
      xx += east * east;
      yy += north * north;
      xy += east * north;
    }
  }
  x /= n;
  y /= n;
  // The direction the points are spread along the most
  const long =
    Math.atan2(2 * (xy / n - x * y), yy / n - y * y - (xx / n - x * x)) /
    2 /
    DEGREES_TO_RADIANS;
  const bearing = long + PATTERN_TURN;
  // The other way round where the pattern would lie right of the airfield
  const right = bearing * DEGREES_TO_RADIANS;
  return x * Math.cos(right) - y * Math.sin(right) > 0
    ? bearing + 180
    : bearing;
}

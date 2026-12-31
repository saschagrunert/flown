/**
 * Flights at a made-up home base, for the films of the story: they taxi,
 * fly circuits, leave and come back, a fix every few seconds.
 */
import type { Airport, PathSegment } from "../../flown/frontend/types";

export const HOME: Airport = {
  name: "EDAQ Halle-Oppin",
  lat: 51.55,
  lon: 11.94,
  code: "EDAQ",
  country: "DE",
};
/** Feet of the ground at HOME, and all around it */
export const HOME_FT = 350;

const KM_PER_DEGREE = 111.32;
const COS = Math.cos((HOME.lat * Math.PI) / 180);

/** A place so many kilometres east and north of the middle of HOME */
export const placeAt = (east: number, north: number): [number, number] => [
  HOME.lat + north / KM_PER_DEGREE,
  HOME.lon + east / (KM_PER_DEGREE * COS),
];

/** East and north of HOME (km), feet above the ground, seconds since the last */
export type Fix = [east: number, north: number, feet: number, seconds: number];

/** The segments of a flight through `fixes` */
export function flightOf(
  id: number,
  fixes: readonly Fix[],
  fields: Partial<PathSegment> = { ground_ft: HOME_FT },
): PathSegment[] {
  return fixes.slice(1).map(([east, north, feet, seconds], index) => {
    const [fromEast, fromNorth] = fixes[index]!;
    const km = Math.hypot(east - fromEast, north - fromNorth);
    return {
      path_id: id,
      coords: [placeAt(fromEast, fromNorth), placeAt(east, north)],
      altitude_ft: HOME_FT + feet,
      groundspeed_knots: (km / seconds) * 1943.84,
      ...fields,
    };
  });
}

/** From the apron to the threshold in 20 steps of 25 m, 5 s each */
export const TAXI_OUT: Fix[] = Array.from({ length: 21 }, (_, step) => [
  -0.2 + step * 0.025,
  0.3,
  0,
  5,
]);
/** Off the runway and away to the east, `km` far */
export const wayOut = (km: number): Fix[] =>
  Array.from({ length: Math.round(km) }, (_, step) => [
    1.3 + step,
    0,
    Math.min(3000, 200 + step * 400),
    20,
  ]);
/** The same way back, down to the runway */
export const wayIn = (km: number): Fix[] =>
  wayOut(km)
    .reverse()
    .map(([east, north, feet, seconds]) => [east, north, feet, seconds]);
export const LANDING: Fix[] = [
  [0.5, 0, 20, 12],
  [0, 0, 0, 12],
];
/** Off the runway, around a circuit 4 km long, and low over it again */
export const ROUND: Fix[] = Array.from({ length: 24 }, (_, step) => {
  const turn = ((step + 1) / 24) * 2 * Math.PI;
  return [
    2 * Math.sin(turn),
    1.5 * (1 - Math.cos(turn)),
    400 * (1 - Math.cos(turn)),
    12,
  ];
});
/** Slow over the field, back to the apron */
export const TAXI_IN: Fix[] = Array.from({ length: 12 }, (_, step) => [
  0,
  0.03 * (step + 1),
  0,
  5,
]);

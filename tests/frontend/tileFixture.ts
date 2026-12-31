/**
 * Writes a Mapbox vector tile, for the code that reads them
 * (utils/vectorTile.ts): only what the films of the story need of one.
 */
export interface FixtureShape {
  /** 1 a point, 2 a line, 3 an area */
  type: 1 | 2 | 3;
  /** Its corners in units of the tile's extent */
  lines: [x: number, y: number][][];
  tags?: Record<string, string | number | boolean>;
}

const varint = (value: number): number[] =>
  value < 128
    ? [value]
    : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
const zigzag = (value: number): number =>
  value < 0 ? -2 * value - 1 : 2 * value;
const field = (number: number, bytes: readonly number[]): number[] => [
  ...varint(number * 8 + 2),
  ...varint(bytes.length),
  ...bytes,
];
const whole = (number: number, value: number): number[] => [
  ...varint(number * 8),
  ...varint(value),
];
const text = (value: string): number[] => [...new TextEncoder().encode(value)];

/** A number as a double, a whole one as sint64 */
function valueOf(value: string | number | boolean): number[] {
  if (typeof value === "string") return field(1, text(value));
  if (typeof value === "boolean") return whole(7, Number(value));
  if (Number.isInteger(value)) return whole(6, zigzag(value));
  const bytes = new Uint8Array(new Float64Array([value]).buffer);
  return [3 * 8 + 1, ...bytes];
}

function commandsOf({ type, lines }: FixtureShape): number[] {
  let [x, y] = [0, 0];
  const to = ([nextX, nextY]: [number, number]): number[] => {
    const step = [zigzag(nextX - x), zigzag(nextY - y)];
    [x, y] = [nextX, nextY];
    return step;
  };
  return lines.flatMap(([first, ...rest]) => [
    1 + 8,
    ...to(first!),
    ...(rest.length ? [2 + 8 * rest.length, ...rest.flatMap(to)] : []),
    ...(type === 3 ? [7 + 8] : []),
  ]);
}

export function writeTile(
  layers: Record<string, FixtureShape[]>,
  extent = 4096,
): Uint8Array {
  return new Uint8Array(
    Object.entries(layers).flatMap(([name, shapes]) => {
      const keys: string[] = [];
      const values: (string | number | boolean)[] = [];
      const at = <T>(list: T[], item: T): number =>
        list.includes(item) ? list.indexOf(item) : list.push(item) - 1;
      const features = shapes.map((shape) =>
        field(2, [
          ...field(
            2,
            Object.entries(shape.tags ?? {}).flatMap(([key, value]) => [
              ...varint(at(keys, key)),
              ...varint(at(values, value)),
            ]),
          ),
          ...whole(3, shape.type),
          ...field(4, commandsOf(shape).flatMap(varint)),
        ]),
      );
      return field(3, [
        ...whole(15, 2),
        ...field(1, text(name)),
        ...features.flat(),
        ...keys.flatMap((key) => field(3, text(key))),
        ...values.flatMap((value) => field(4, valueOf(value))),
        ...whole(5, extent),
      ]);
    }),
  );
}

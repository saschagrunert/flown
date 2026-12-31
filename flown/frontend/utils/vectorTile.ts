/**
 * Reads Mapbox vector tiles (version 2 of their specification): the shapes
 * of the layers one asks for, with what is known of each. MapLibre has a
 * reader of its own for the map, but hands nothing out.
 */

/** A shape of a tile */
export interface TileShape {
  /** An area with its holes, or else lines; points are left out */
  area: boolean;
  /** Its corners, 0 to 1 across the tile from its north-west, and beyond */
  lines: [x: number, y: number][][];
  tags: Record<string, string | number | boolean>;
}

/** The kinds of field a message holds */
const VARINT = 0;
const FIXED_64 = 1;
const BYTES = 2;
const FIXED_32 = 5;

/** What a shape is, and what its corners are drawn with */
const POINT = 1;
const AREA = 3;
const MOVE = 1;
const LINE = 2;
const CLOSE = 7;

/** The corners of a tile that does not say how many it has to a side */
const EXTENT = 4096;

type Field = [number: number, value: number | Uint8Array];

/** The number at `at` of `bytes`, and where the next begins */
function varint(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (;;) {
    const byte = bytes[at++];
    if (byte === undefined) throw new Error("A vector tile ends too early");
    value += (byte & 127) * scale;
    if (byte < 128) return [value, at];
    scale *= 128;
  }
}

/** The fields of a message, one after the other */
function* fieldsOf(bytes: Uint8Array): Generator<Field> {
  for (let at = 0; at < bytes.length;) {
    let key: number;
    [key, at] = varint(bytes, at);
    const kind = key & 7;
    const field = key >>> 3;
    if (kind === VARINT) {
      let value: number;
      [value, at] = varint(bytes, at);
      yield [field, value];
      continue;
    }
    let length = kind === FIXED_64 ? 8 : kind === FIXED_32 ? 4 : -1;
    if (kind === BYTES) [length, at] = varint(bytes, at);
    if (length < 0) throw new Error("A vector tile has an unknown field");
    yield [field, bytes.subarray(at, at + length)];
    at += length;
  }
}

/** The numbers of a packed field */
function numbers(bytes: Uint8Array): number[] {
  const all: number[] = [];
  for (let at = 0; at < bytes.length;) {
    let value: number;
    [value, at] = varint(bytes, at);
    all.push(value);
  }
  return all;
}

const text = new TextDecoder();
const signed = (value: number): number =>
  value % 2 ? -(value + 1) / 2 : value / 2;

/** What a tag says; one that is not a text or a number says true or false */
function valueOf(bytes: Uint8Array): string | number | boolean {
  for (const [field, value] of fieldsOf(bytes)) {
    if (typeof value === "number") {
      return field === 7 ? value > 0 : field === 6 ? signed(value) : value;
    }
    if (field === 1) return text.decode(value);
    const view = new DataView(value.buffer, value.byteOffset, value.length);
    return field === 2 ? view.getFloat32(0, true) : view.getFloat64(0, true);
  }
  return false;
}

/** The lines the commands of a shape draw */
function linesOf(commands: readonly number[], extent: number) {
  const lines: TileShape["lines"] = [];
  let [x, y] = [0, 0];
  for (let at = 0; at < commands.length;) {
    const command = commands[at++]!;
    if ((command & 7) === CLOSE) continue;
    for (let count = command >>> 3; count > 0; count--) {
      x += signed(commands[at++] ?? 0);
      y += signed(commands[at++] ?? 0);
      if ((command & 7) === MOVE) lines.push([]);
      else if ((command & 7) !== LINE) throw new Error("Not a vector tile");
      lines.at(-1)?.push([x / extent, y / extent]);
    }
  }
  return lines;
}

/** The shapes of a tile by the names of `layers` they are in */
export function vectorTile(
  tile: Uint8Array,
  layers: ReadonlySet<string>,
): Map<string, TileShape[]> {
  const found = new Map<string, TileShape[]>();
  for (const [field, layer] of fieldsOf(tile)) {
    if (field !== 3 || typeof layer === "number") continue;
    let name = "";
    let extent = EXTENT;
    const shapes: Uint8Array[] = [];
    const keys: string[] = [];
    const values: (string | number | boolean)[] = [];
    for (const [of, value] of fieldsOf(layer)) {
      if (typeof value === "number") {
        if (of === 5) extent = value;
      } else if (of === 1) name = text.decode(value);
      else if (of === 2) shapes.push(value);
      else if (of === 3) keys.push(text.decode(value));
      else if (of === 4) values.push(valueOf(value));
    }
    if (!layers.has(name)) continue;
    found.set(
      name,
      shapes.flatMap((shape): TileShape[] => {
        let kind = 0;
        let pairs: number[] = [];
        let commands: number[] = [];
        for (const [of, value] of fieldsOf(shape)) {
          if (typeof value === "number") {
            if (of === 3) kind = value;
          } else if (of === 2) pairs = numbers(value);
          else if (of === 4) commands = numbers(value);
        }
        if (kind <= POINT) return [];
        const tags: TileShape["tags"] = {};
        for (let i = 0; i + 1 < pairs.length; i += 2) {
          const [key, value] = [keys[pairs[i]!], values[pairs[i + 1]!]];
          if (key !== undefined && value !== undefined) tags[key] = value;
        }
        return [
          { area: kind === AREA, lines: linesOf(commands, extent), tags },
        ];
      }),
    );
  }
  return found;
}

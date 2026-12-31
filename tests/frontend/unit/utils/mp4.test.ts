import { describe, expect, it } from "vitest";
import { mp4, type VideoSample } from "../../../../flown/frontend/utils/mp4";

const FORMAT = { width: 1080, height: 1920, fps: 30 };
const CONFIG = new Uint8Array([1, 100, 0, 40, 255]);
const sample = (frame: number, length: number, key = false): VideoSample => ({
  data: new Uint8Array(length).fill(frame + 1),
  key,
  frame,
});

/** The boxes that hold others, and the bytes before the first of those */
const NESTS: Record<string, number> = {
  moov: 0,
  trak: 0,
  edts: 0,
  mdia: 0,
  minf: 0,
  dinf: 0,
  stbl: 0,
  dref: 8,
  stsd: 8,
  avc1: 78,
};

/** The boxes of a file by their path, such as "moov/trak/tkhd" */
function boxesOf(
  bytes: DataView,
  from = 0,
  to = bytes.byteLength,
  path = "",
): Map<string, DataView> {
  const boxes = new Map<string, DataView>();
  for (let at = from; at < to;) {
    const size = bytes.getUint32(at);
    const type = String.fromCharCode(
      ...[4, 5, 6, 7].map((i) => bytes.getUint8(at + i)),
    );
    expect(size).toBeGreaterThanOrEqual(8);
    expect(at + size).toBeLessThanOrEqual(to);
    boxes.set(path + type, new DataView(bytes.buffer, at + 8, size - 8));
    const nest = NESTS[type];
    if (nest !== undefined) {
      const inner = boxesOf(bytes, at + 8 + nest, at + size, `${path}${type}/`);
      inner.forEach((box, name) => boxes.set(name, box));
    }
    at += size;
  }
  return boxes;
}

/** jsdom's Blob hands its bytes to a FileReader alone */
const bytesOf = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });

async function read(samples: VideoSample[]) {
  const blob = mp4(samples, CONFIG, FORMAT);
  const buffer = await bytesOf(blob);
  const boxes = boxesOf(new DataView(buffer));
  const table = (name: string): number[] => {
    const box = boxes.get(`moov/trak/mdia/minf/stbl/${name}`)!;
    // After the version and the flags
    return Array.from({ length: box.byteLength / 4 - 1 }, (_, i) =>
      box.getUint32(4 + i * 4),
    );
  };
  return { blob, buffer, boxes, table };
}

describe("an MP4", () => {
  const SAMPLES = [sample(0, 40, true), sample(1, 5), sample(2, 7, true)];

  it("has its index before its pictures", async () => {
    const { blob, boxes } = await read(SAMPLES);
    expect(blob.type).toBe("video/mp4");
    expect([...boxes.keys()].filter((name) => !name.includes("/"))).toEqual([
      "ftyp",
      "moov",
      "mdat",
    ]);
  });

  it("says how large, how long and how to be read", async () => {
    const { boxes } = await read(SAMPLES);
    const head = boxes.get("moov/mvhd")!;
    // The units of a second, and three frames of them
    expect([head.getUint32(12), head.getUint32(16)]).toEqual([90000, 9000]);
    const track = boxes.get("moov/trak/tkhd")!;
    expect(track.byteLength).toBe(84);
    expect(track.getUint32(76) >>> 16).toBe(1080);
    expect(track.getUint32(80) >>> 16).toBe(1920);
    const config = boxes.get("moov/trak/mdia/minf/stbl/stsd/avc1/avcC")!;
    expect(
      new Uint8Array(config.buffer, config.byteOffset, config.byteLength),
    ).toEqual(CONFIG);
  });

  it("finds each picture by its size and the place of the first", async () => {
    const { buffer, table } = await read(SAMPLES);
    expect(table("stsz")).toEqual([0, 3, 40, 5, 7]);
    expect(table("stss")).toEqual([2, 1, 3]);
    expect(table("stts")).toEqual([1, 3, 3000]);
    const [, offset] = table("stco");
    expect(new Uint8Array(buffer, offset, 41)).toEqual(
      new Uint8Array([...new Array<number>(40).fill(1), 2]),
    );
    expect(buffer.byteLength).toBe(offset! + 52);
  });

  it("needs no order of its own for pictures that kept theirs", async () => {
    const { boxes } = await read(SAMPLES);
    expect(boxes.has("moov/trak/mdia/minf/stbl/ctts")).toBe(false);
    expect(boxes.has("moov/trak/edts")).toBe(false);
  });

  it("puts pictures an encoder reordered back", async () => {
    const { boxes, table } = await read([
      sample(0, 9, true),
      sample(2, 9),
      sample(1, 9),
    ]);
    // Shown at 0, 2 and 1, one frame after they could have been decoded
    expect(table("ctts")).toEqual([3, 1, 3000, 1, 6000, 1, 0]);
    expect(boxes.get("moov/trak/edts/elst")!.getUint32(12)).toBe(3000);
  });
});

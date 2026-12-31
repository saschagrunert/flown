/**
 * An MP4 file around the pictures a VideoEncoder made: one H.264 track
 * without sound, and its index in front, so a player starts on the first
 * bytes. A library for it is several times the size of the story, and of
 * all the format holds a film of one encoder needs only this.
 */

/** A picture as the encoder handed it over */
export interface VideoSample {
  data: Uint8Array<ArrayBuffer>;
  /** Whether it can be shown without the ones before it */
  key: boolean;
  /** Which picture of the film it is: an encoder may reorder them */
  frame: number;
}

/** Units of time per second: every usual rate has whole frames of it */
const TIMESCALE = 90000;

/** Bytes and boxes, which are nested as deep as the format is */
type Bytes = readonly (number | Bytes)[];

const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
const u32 = (n: number): number[] => [...u16(n >>> 16), ...u16(n)];
const ascii = (text: string): number[] =>
  Array.from(text, (letter) => letter.charCodeAt(0));
const zeros = (count: number): number[] => new Array<number>(count).fill(0);

function box(type: string, ...parts: Bytes): number[] {
  const content = parts.flat(Infinity as 9) as number[];
  return [...u32(content.length + 8), ...ascii(type), ...content];
}

/** A box with a version and flags */
const full = (type: string, flags: number, ...parts: Bytes): number[] =>
  box(type, u32(flags), ...parts);

/** The matrix of a picture that is neither turned nor scaled */
const UPRIGHT = [1, 0, 0, 0, 1, 0, 0, 0, 0x4000].flatMap((n) => u32(n << 16));

/** The index: how long, how large and where each picture is */
function index(
  samples: readonly VideoSample[],
  config: Uint8Array,
  width: number,
  height: number,
  fps: number,
  offset: number,
): number[] {
  const count = samples.length;
  const step = TIMESCALE / fps;
  const duration = u32(count * step);
  // A picture encoded ahead of the ones shown before it says by how much
  // it is shown later than it is decoded, which may not be negative
  const delay = Math.max(0, ...samples.map(({ frame }, at) => at - frame));
  const reordered = samples.some(({ frame }, at) => frame !== at);
  const keys = samples.flatMap(({ key }, at) => (key ? [at + 1] : []));
  const table = box(
    "stbl",
    full(
      "stsd",
      0,
      u32(1),
      box(
        "avc1",
        zeros(6),
        u16(1),
        zeros(16),
        u16(width),
        u16(height),
        // 72 pixels to an inch, both ways
        u32(0x480000),
        u32(0x480000),
        u32(0),
        u16(1),
        zeros(32),
        u16(24),
        u16(0xffff),
        box("avcC", Array.from(config)),
      ),
    ),
    full("stts", 0, u32(1), u32(count), u32(step)),
    reordered
      ? full(
          "ctts",
          0,
          u32(count),
          samples.map(({ frame }, at) => [
            u32(1),
            u32((frame - at + delay) * step),
          ]),
        )
      : [],
    full("stss", 0, u32(keys.length), keys.map(u32)),
    // All of them in one piece
    full("stsc", 0, u32(1), u32(1), u32(count), u32(1)),
    full(
      "stsz",
      0,
      u32(0),
      u32(count),
      samples.map(({ data }) => u32(data.length)),
    ),
    full("stco", 0, u32(1), u32(offset)),
  );
  const track = box(
    "trak",
    full(
      "tkhd",
      3,
      zeros(8),
      u32(1),
      u32(0),
      duration,
      zeros(16),
      UPRIGHT,
      u32(width << 16),
      u32(height << 16),
    ),
    // Shown from the first picture on, not from the delay
    delay
      ? box(
          "edts",
          full("elst", 0, u32(1), duration, u32(delay * step), u32(1 << 16)),
        )
      : [],
    box(
      "mdia",
      // 0x55c4: in no language
      full("mdhd", 0, zeros(8), u32(TIMESCALE), duration, u16(0x55c4), u16(0)),
      full("hdlr", 0, u32(0), ascii("vide"), zeros(12), ascii("Video\0")),
      box(
        "minf",
        full("vmhd", 1, zeros(8)),
        box("dinf", full("dref", 0, u32(1), full("url ", 1))),
        table,
      ),
    ),
  );
  return box(
    "moov",
    full(
      "mvhd",
      0,
      zeros(8),
      u32(TIMESCALE),
      duration,
      u32(1 << 16),
      u16(0x100),
      zeros(10),
      UPRIGHT,
      zeros(24),
      u32(2),
    ),
    track,
  );
}

/**
 * The film of `samples`, in the order they were encoded in. `config` is
 * what the encoder says of its stream (the avcC of its decoderConfig).
 */
export function mp4(
  samples: readonly VideoSample[],
  config: Uint8Array,
  { width, height, fps }: { width: number; height: number; fps: number },
): Blob {
  const type = box("ftyp", ascii("isom"), u32(512), ascii("isomiso2avc1mp41"));
  const indexAt = (offset: number): number[] =>
    index(samples, config, width, height, fps, offset);
  // The index says where the pictures begin, which is after it: its length
  // does not depend on what it says
  const media = type.length + indexAt(0).length + 8;
  const size = samples.reduce((sum, { data }) => sum + data.length, 0);
  return new Blob(
    [
      new Uint8Array(type),
      new Uint8Array(indexAt(media)),
      new Uint8Array([...u32(size + 8), ...ascii("mdat")]),
      ...samples.map(({ data }) => data),
    ],
    { type: "video/mp4" },
  );
}

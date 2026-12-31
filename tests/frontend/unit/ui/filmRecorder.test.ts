import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILM_FPS,
  FILM_SECONDS,
} from "../../../../flown/frontend/calculations/filmShot";
import {
  filmEncoding,
  recordFilm,
} from "../../../../flown/frontend/ui/filmRecorder";

const TOTAL = FILM_SECONDS * FILM_FPS;

/** An encoder that hands every picture back at once, as one byte */
class MockEncoder {
  static supported: (codec: string) => boolean = () => true;
  static description: BufferSource | undefined;
  static failsAt = Infinity;
  static made: MockEncoder[] = [];
  state = "unconfigured";
  encodeQueueSize = 0;
  keys: number[] = [];
  count = 0;

  constructor(
    private readonly init: {
      output: (chunk: unknown, metadata?: unknown) => void;
      error: (error: DOMException) => void;
    },
  ) {
    MockEncoder.made.push(this);
  }
  static isConfigSupported({ codec }: { codec: string }) {
    if (codec === "avc1.640028" && !MockEncoder.supported(codec)) {
      return Promise.reject(new TypeError("Unknown codec"));
    }
    return Promise.resolve({ supported: MockEncoder.supported(codec) });
  }
  configure() {
    this.state = "configured";
  }
  encode({ timestamp }: { timestamp: number }, { keyFrame = false }) {
    const frame = this.count++;
    if (keyFrame) this.keys.push(frame);
    if (frame === MockEncoder.failsAt) {
      this.init.error(new DOMException("Out of memory", "OperationError"));
      return;
    }
    // Behind for a moment every now and then
    if (frame % 200 === 100) {
      this.encodeQueueSize = 9;
      setTimeout(() => (this.encodeQueueSize = 0), 5);
    }
    this.init.output(
      {
        byteLength: 1,
        copyTo: (to: Uint8Array) => to.set([frame & 255]),
        type: keyFrame ? "key" : "delta",
        timestamp,
      },
      frame
        ? undefined
        : { decoderConfig: { description: MockEncoder.description } },
    );
  }
  flush() {
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
  }
}

const closed = vi.fn();
const film = {
  canvas: document.createElement("canvas"),
  draw: vi.fn(),
  seconds: FILM_SECONDS,
};
const ENCODING = { codec: "avc1.640028", width: 1080, height: 1920 };

beforeEach(() => {
  MockEncoder.supported = () => true;
  MockEncoder.description = new Uint8Array([1, 2, 3]).buffer;
  MockEncoder.failsAt = Infinity;
  MockEncoder.made = [];
  film.draw.mockReset();
  closed.mockReset();
  vi.stubGlobal("VideoEncoder", MockEncoder);
  vi.stubGlobal(
    "VideoFrame",
    class {
      timestamp: number;
      close = closed;
      constructor(_canvas: unknown, { timestamp }: { timestamp: number }) {
        this.timestamp = timestamp;
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("how a browser encodes a film", () => {
  it("is H.264 in the best profile it has", async () => {
    expect(await filmEncoding()).toMatchObject({
      codec: "avc1.640028",
      width: 1080,
      height: 1920,
      framerate: 30,
    });
    MockEncoder.supported = (codec) => codec === "avc1.42e028";
    expect((await filmEncoding())!.codec).toBe("avc1.42e028");
  });

  it("is not at all where it has none", async () => {
    MockEncoder.supported = () => false;
    expect(await filmEncoding()).toBeNull();
    vi.stubGlobal("VideoEncoder", undefined);
    expect(await filmEncoding()).toBeNull();
  });
});

describe("recording a film", () => {
  const go = new AbortController().signal;

  it("draws every picture once and hands over a file", async () => {
    const progress = vi.fn();
    const blob = await recordFilm(film, ENCODING, go, progress);
    expect(blob!.type).toBe("video/mp4");
    expect(blob!.size).toBeGreaterThan(TOTAL);
    expect(film.draw).toHaveBeenCalledTimes(TOTAL);
    expect(film.draw).toHaveBeenLastCalledWith((TOTAL - 1) / FILM_FPS);
    expect(progress).toHaveBeenLastCalledWith(1);
    expect(closed).toHaveBeenCalledTimes(TOTAL);
    const [encoder] = MockEncoder.made;
    expect(encoder!.keys.slice(0, 3)).toEqual([0, 60, 120]);
    expect(encoder!.state).toBe("closed");
  });

  it("stops when it is given up", async () => {
    const stop = new AbortController();
    const blob = await recordFilm(film, ENCODING, stop.signal, (part) => {
      if (part > 0.01) stop.abort();
    });
    expect(blob).toBeNull();
    expect(film.draw.mock.calls.length).toBeLessThan(10);
    expect(MockEncoder.made[0]!.state).toBe("closed");
  });

  it("says why it could not go on", async () => {
    MockEncoder.failsAt = 3;
    await expect(recordFilm(film, ENCODING, go, vi.fn())).rejects.toThrow(
      "Out of memory",
    );
    expect(MockEncoder.made[0]!.state).toBe("closed");
  });

  it("needs to know how the film is to be played", async () => {
    MockEncoder.description = undefined;
    await expect(recordFilm(film, ENCODING, go, vi.fn())).rejects.toThrow(
      /how to play/,
    );
  });
});

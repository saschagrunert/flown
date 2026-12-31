/**
 * A film of the story as an MP4: its pictures one by one through the
 * browser's own encoder (WebCodecs) into the file of utils/mp4.ts. Nothing
 * of it leaves the device.
 */
import { FILM_FPS, FILM_HEIGHT, FILM_WIDTH } from "../calculations/filmShot";
import { mp4, type VideoSample } from "../utils/mp4";
import { nextTask } from "../utils/nextTask";
import type { FilmRenderer } from "./filmRenderer";

/**
 * H.264, which every app that takes a video takes, at the level of this
 * size and rate: its high profile, or what a device has instead
 */
const CODECS = ["avc1.640028", "avc1.4d0028", "avc1.42e028"];

/** A film of thin bright lines on black shows every saving */
const BITRATE = 10_000_000;

/** Pictures from one that stands on its own to the next */
const KEY_FRAMES = 2 * FILM_FPS;

/** Pictures the encoder may be behind before the next is drawn */
const QUEUE = 4;

const MICROSECONDS = 1e6;

/** How this browser encodes a film, or null where it cannot */
export async function filmEncoding(): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === "undefined") return null;
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = {
      codec,
      width: FILM_WIDTH,
      height: FILM_HEIGHT,
      framerate: FILM_FPS,
      bitrate: BITRATE,
      latencyMode: "quality",
      avc: { format: "avc" },
    };
    try {
      const { supported } = await VideoEncoder.isConfigSupported(config);
      if (supported) return config;
    } catch {
      // Not even the question: the next one
    }
  }
  return null;
}

/**
 * Until the encoder has taken a picture. The timer is for a browser that
 * does not say so, and for an encoder that failed.
 */
const room = (encoder: VideoEncoder): Promise<unknown> =>
  new Promise((resolve) => {
    encoder.ondequeue = resolve;
    setTimeout(resolve, 20);
  });

/**
 * Record `film` from its first second to its last, and say after each
 * picture how much of it is made, from 0 to 1. Null once `signal` gives it
 * up; throws where the browser cannot go on.
 */
export async function recordFilm(
  film: Pick<FilmRenderer, "canvas" | "draw" | "seconds">,
  encoding: VideoEncoderConfig,
  signal: AbortSignal,
  progress: (part: number) => void,
): Promise<Blob | null> {
  const total = Math.round(film.seconds * FILM_FPS);
  const samples: VideoSample[] = [];
  let config: Uint8Array | null = null;
  let failure: DOMException | null = null;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({
        data,
        key: chunk.type === "key",
        frame: Math.round((chunk.timestamp * FILM_FPS) / MICROSECONDS),
      });
      const description = metadata?.decoderConfig?.description;
      if (description && !config) {
        config = ArrayBuffer.isView(description)
          ? new Uint8Array(
              description.buffer,
              description.byteOffset,
              description.byteLength,
            )
          : new Uint8Array(description);
      }
    },
    error(error) {
      failure = error;
    },
  });
  /** As a function, or the compiler takes it for the null it began as */
  const check = (): void => {
    if (failure) throw failure as Error;
  };
  try {
    encoder.configure(encoding);
    for (let frame = 0; frame < total; frame++) {
      check();
      if (signal.aborted) return null;
      film.draw(frame / FILM_FPS);
      const picture = new VideoFrame(film.canvas, {
        timestamp: Math.round((frame * MICROSECONDS) / FILM_FPS),
        duration: Math.round(MICROSECONDS / FILM_FPS),
      });
      encoder.encode(picture, { keyFrame: frame % KEY_FRAMES === 0 });
      picture.close();
      progress((frame + 1) / total);
      // Let the page draw, answer and hand over what the encoder made
      await nextTask();
      while (encoder.encodeQueueSize > QUEUE && !failure) await room(encoder);
    }
    await encoder.flush();
    check();
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (signal.aborted) return null;
  if (!config) throw new Error("The encoder did not say how to play the film");
  return mp4(samples, config, {
    width: FILM_WIDTH,
    height: FILM_HEIGHT,
    fps: FILM_FPS,
  });
}

/**
 * The films of the story in its view: a tile each after the slides, which
 * makes its film when it is asked to and hands it over when it is asked
 * again. Making one takes a phone half a minute or so and draws all it has
 * got, so none is made ahead, and one at a time. The tile shows it being
 * drawn, and plays it once it is made.
 *
 * Sharing is a press of its own, as for the slides: the share sheet opens
 * only while a press still counts, and by the time a film is made the one
 * that asked for it does not.
 */
import type { StoryFilm } from "../features/storyFilms";
import { logError } from "../utils/logger";
import { prefersReducedMotion } from "../utils/motion";
import { dismissToast, showToast } from "../utils/toast";
import { recordFilm } from "./filmRecorder";
import { makeStoryFilm, type LoadGround } from "./storyFilm";

export const FILM_FAILED_MESSAGE = "Could not make the video. Try again.";

/** What the tiles need of the view they are in */
export interface FilmTileOptions {
  /** Names the files: "flown_2026" */
  fileStem: string;
  /** How this browser encodes them (filmEncoding) */
  encoding: VideoEncoderConfig;
  flags: ReadonlyMap<string, CanvasImageSource>;
  loadGround: LoadGround;
  /** What the button says that hands a film over */
  handOver: "Share video" | "Save video";
  /** Hands it over, and says what came of it itself */
  deliver: (file: File) => Promise<void>;
  /** Gives up what is being made: the view was closed */
  signal: AbortSignal;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = "",
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
}

/**
 * Keep the screen of a phone on, which would switch off and stop the page
 * before the film is made; says how to let it go. Asked for again as the page
 * shows again, as the browser lets go of the lock of a hidden one. The
 * replay has its own (ui/wakeLock.ts), which is in another bundle.
 */
function stayAwake(): () => void {
  let lock: Promise<WakeLockSentinel | void> | undefined;
  const ask = (): void => {
    // Not known here, or not allowed: a low battery, say
    if (!document.hidden)
      lock = navigator.wakeLock?.request("screen").catch(() => {});
  };
  ask();
  document.addEventListener("visibilitychange", ask);
  return () => {
    document.removeEventListener("visibilitychange", ask);
    void lock?.then((held) => held?.release());
  };
}

/** The film as it plays in its tile, over and over like a story does */
function playerOf(url: string, name: string): HTMLVideoElement {
  const video = element("video", "story-film-video");
  video.src = url;
  video.muted = video.loop = video.playsInline = video.controls = true;
  video.autoplay = !prefersReducedMotion();
  video.setAttribute("aria-label", name);
  return video;
}

/** A tile for each of `films` */
export function filmTiles(
  films: readonly StoryFilm[],
  options: FilmTileOptions,
): HTMLElement[] {
  const buttons: HTMLButtonElement[] = [];
  /** While one is made the others wait */
  const hold = (held: boolean): void =>
    buttons.forEach((button) => (button.disabled = held));
  /** A button that was disabled has lost the focus to the page */
  const refocus = (button: HTMLButtonElement): void => {
    if (document.activeElement === document.body) button.focus();
  };
  return films.map((film) => {
    const tile = element("section", "story-film");
    tile.setAttribute("aria-label", film.name);
    const picture = element("div", "story-film-picture");
    const name = element("h3", "story-film-name", film.name);
    const about = element("p", "story-film-about", film.about);
    picture.append(name, about);
    const button = element("button", "btn-surface", "Make video");
    button.type = "button";
    buttons.push(button);
    tile.append(picture, button);

    const make = async (): Promise<void> => {
      const { signal } = options;
      dismissToast(FILM_FAILED_MESSAGE);
      hold(true);
      button.textContent = "Making video…";
      const letSleep = stayAwake();
      let renderer: Awaited<ReturnType<typeof makeStoryFilm>> | undefined;
      let blob: Blob | null = null;
      try {
        renderer = await makeStoryFilm(film, options.flags, options.loadGround);
        if (signal.aborted) return;
        renderer.canvas.className = "story-film-video";
        picture.replaceChildren(renderer.canvas);
        blob = await recordFilm(renderer, options.encoding, signal, (part) => {
          button.textContent = `Making video, ${Math.floor(part * 100)}%`;
        });
      } catch (error) {
        logError(error);
        showToast(FILM_FAILED_MESSAGE, "error");
      } finally {
        renderer?.destroy();
        letSleep();
        hold(false);
        refocus(button);
      }
      if (signal.aborted) return;
      if (!blob) {
        picture.replaceChildren(name, about);
        button.textContent = "Make video";
        return;
      }
      const url = URL.createObjectURL(blob);
      signal.addEventListener("abort", () => URL.revokeObjectURL(url));
      picture.replaceChildren(playerOf(url, film.name));
      button.textContent = options.handOver;
      const file = new File([blob], `${options.fileStem}_${film.id}.mp4`, {
        type: blob.type,
      });
      button.onclick = () => {
        button.disabled = true;
        void options.deliver(file).finally(() => {
          button.disabled = false;
          refocus(button);
        });
      };
    };
    button.onclick = () => void make();
    // Where it looks like something to play, it is to be pressed as well
    picture.onclick = () => {
      if (picture.contains(name)) button.click();
    };
    return tile;
  });
}

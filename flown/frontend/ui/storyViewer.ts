/**
 * The story view of Wrapped: the slides of the year one beside the other,
 * and the button that hands them over.
 *
 * The view lies over the dialog, whose markup holds it (map_template.html),
 * and fills as the slides are drawn: a slide takes a moment, all of them
 * seconds on a phone, and a view that opened only then left the press
 * without an answer. Each slide is kept as a JPEG and shown from it. The
 * canvas it was drawn on is 8 MB and is let go at once.
 *
 * What the slides are drawn with beside the flights is loaded here first:
 * the flags of the countries, which are the site's own files, and the
 * ground of the cover, which is the map's satellite imagery and the 3D
 * view's elevation, a few dozen tiles of each from their servers. They are
 * read with fetch(), which the page's policy allows for both, so the
 * canvas they are drawn on can still be read. What does not arrive in time
 * is left out: the cover is drawn without its ground, a pin without its
 * flag.
 *
 * Share is a press of its own, on pictures that are there already, so the
 * share sheet opens while the press still counts (the poster has to race
 * its map for that, see EXPORT_SHARE_WAIT_MS in ui/mapExport.ts). A phone
 * gets the share sheet with every slide, from where they go to a story;
 * where files cannot be shared the slides are saved as one ZIP archive,
 * since a browser asks before it saves several files one after another.
 */
import {
  buildStory,
  type StoryInput,
  type StorySlide,
} from "../features/story";
import { domCache } from "../utils/domCache";
import { isSmallDevice } from "../utils/device";
import { logError } from "../utils/logger";
import { showToast } from "../utils/toast";
import { zip } from "../utils/zip";
import {
  coverTiles,
  paintSlide,
  STORY_ELEVATION_URL,
  STORY_HEIGHT,
  STORY_IMAGERY_URL,
  STORY_WIDTH,
  tileKey,
  type StoryAssets,
  type StoryTile,
} from "./storyArt";
import { isAbortError } from "./uiToggles";

/** In the words Firefox asks for the permission in */
export const STORY_HIDDEN_MESSAGE =
  "This browser hides the pixels of the slides. " +
  "Allow this site to use canvas image data and try again.";

export const STORY_FAILED_MESSAGE = "Could not draw the story. Try again.";

/**
 * How long the ground of the cover and the flags may take before the
 * slides are drawn without what is missing
 */
export const STORY_GROUND_WAIT_MS = 6000;

/** The size a flag is drawn from: four to three, as the site has them */
const FLAG_SIZE = 'width="640" height="480"';

/** What the dialog tells the view beside the year itself */
export interface StoryOptions {
  /** Names the files: "flown_2026" */
  fileStem: string;
  /** What an app that takes the slides may write next to them */
  title: string;
  /** Closes the view from outside: the dialog closed, or shows other data */
  signal: AbortSignal;
  /** Where the flag of a country is, if the site has it (countryFlagSrc) */
  flagSrc: (country: string) => string | null;
}

/**
 * Whether the browser answers with random pixels where the page reads a
 * canvas (Firefox's resistFingerprinting): the slides would be stripes.
 * As hidesCanvas of ui/mapExport.ts, which is another bundle's.
 */
function hidesCanvas(): boolean {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx?.fillRect(0, 0, 8, 8);
  // Filled with black: every colour reads as 0, and every fourth value is alpha
  return !!ctx
    ?.getImageData(0, 0, 8, 8)
    .data.some((value, at) => at % 4 < 3 && value > 16);
}

/** Whether the slides go to the share sheet of a phone (see deliver) */
function sharesFiles(): boolean {
  return (
    isSmallDevice() &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  );
}

function download(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = filename;
  link.href = href;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}

/**
 * Hand the slides over: to the share sheet where it takes files, as one
 * archive otherwise, and where sharing fails for another reason than the
 * user's
 */
async function deliver(
  files: File[],
  options: StoryOptions,
): Promise<"shared" | "saved" | "cancelled"> {
  if (sharesFiles() && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: options.title });
      return "shared";
    } catch (error) {
      if (isAbortError(error)) return "cancelled";
    }
  }
  const entries = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );
  download(zip(entries), options.fileStem + "_story.zip");
  return "saved";
}

/**
 * A flag as a picture a canvas draws. The site's flags say how they are
 * proportioned and not how large they are, and Firefox draws no such
 * picture on a canvas, so the size is written into a copy.
 */
async function loadFlag(
  url: string,
  signal: AbortSignal,
): Promise<HTMLImageElement | null> {
  let copy = "";
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    const svg = await response.text();
    const sized = /^<svg\b[^>]*\swidth=/.test(svg)
      ? svg
      : svg.replace("<svg", "<svg " + FLAG_SIZE);
    copy = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
    const image = new Image();
    image.src = copy;
    await image.decode();
    return image;
  } catch {
    return null;
  } finally {
    if (copy) URL.revokeObjectURL(copy);
  }
}

/** A tile from a server, as it is: no colour of it is to be made another */
async function loadTile(
  template: string,
  [zoom, column, row]: StoryTile,
  signal: AbortSignal,
): Promise<ImageBitmap | null> {
  // A column off the end of the map is the one it goes on with
  const wrapped = ((column % 2 ** zoom) + 2 ** zoom) % 2 ** zoom;
  const url = template
    .replace("{z}", String(zoom))
    .replace("{x}", String(wrapped))
    .replace("{y}", String(row));
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    return await createImageBitmap(await response.blob(), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
  } catch {
    return null;
  }
}

/** The entries of `keys` that `load` found something for */
async function loaded<K, V>(
  keys: readonly K[],
  name: (key: K) => string,
  load: (key: K) => Promise<V | null>,
): Promise<Map<string, V>> {
  const found = new Map<string, V>();
  await Promise.all(
    keys.map(async (key) => {
      const value = await load(key);
      if (value) found.set(name(key), value);
    }),
  );
  return found;
}

/**
 * What the slides are drawn with (see the head of this file). It has
 * STORY_GROUND_WAIT_MS to arrive, and what has not by then is left out;
 * `signal` gives all of it up.
 */
async function loadAssets(
  tiles: readonly StoryTile[],
  flags: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Promise<StoryAssets> {
  const waiting = new AbortController();
  const giveUp = (): void => waiting.abort();
  const timer = setTimeout(giveUp, STORY_GROUND_WAIT_MS);
  signal.addEventListener("abort", giveUp, { once: true });
  // Closed while the fonts came: an abort that is over tells no listener
  if (signal.aborted) giveUp();
  try {
    const [flagImages, imagery, elevation] = await Promise.all([
      loaded(
        [...flags],
        ([country]) => country,
        ([, url]) => loadFlag(url, waiting.signal),
      ),
      loaded(tiles, tileKey, (tile) =>
        loadTile(STORY_IMAGERY_URL, tile, waiting.signal),
      ),
      loaded(tiles, tileKey, (tile) =>
        loadTile(STORY_ELEVATION_URL, tile, waiting.signal),
      ),
    ]);
    return { flags: flagImages, tiles: imagery, elevation };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", giveUp);
  }
}

/** What a screen reader says of a slide: its words, in one sentence */
function describe(slide: StorySlide, index: number, total: number): string {
  return (
    `Slide ${index + 1} of ${total}: ${slide.label}. ` +
    [`${slide.figure} ${slide.unit}.`, ...slide.notes].join(" ")
  );
}

const jpegOf = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));

/** Let the page draw and answer before the next slide is worked out */
const breathe = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve));

/**
 * Show the story of `input` over the dialog, until its Back, Escape or
 * `options.signal` closes it; resolves once it is closed. False when the
 * view could not open: the markup is not there, or the browser hides its
 * canvases, which it says. A slide that cannot be drawn closes it too,
 * with a toast that says so.
 */
export async function showStory(
  input: StoryInput,
  options: StoryOptions,
): Promise<boolean> {
  const view = domCache.get("wrapped-story-view");
  const strip = domCache.get("wrapped-story-slides");
  const share = domCache.get("wrapped-story-share", HTMLButtonElement);
  const back = domCache.get("wrapped-story-close", HTMLButtonElement);
  if (!view || !strip || !share || !back || options.signal.aborted) {
    return false;
  }
  if (hidesCanvas()) {
    showToast(STORY_HIDDEN_MESSAGE, "error");
    return false;
  }
  const story = buildStory(input);
  const total = story.slides.length;
  const names = story.airports.map((airport) => airport.name).join("");
  const images = story.slides.map((slide, index) => {
    const image = document.createElement("img");
    image.className = "story-slide";
    image.width = STORY_WIDTH;
    image.height = STORY_HEIGHT;
    image.alt = describe(slide, index, total);
    return image;
  });
  strip.replaceChildren(...images);
  strip.scrollLeft = 0;
  const count = domCache.get("wrapped-story-count");
  if (count) count.textContent = `${total} slides`;
  const label = domCache.get("wrapped-story-share-label");
  if (label) label.textContent = sharesFiles() ? "Share" : "Save all";
  share.disabled = true;

  // What lies under the view is not to be reached while it is open
  const under = domCache.get("wrapped-container");
  under?.setAttribute("inert", "");
  view.hidden = false;
  back.focus();

  const listening = new AbortController();
  const urls: string[] = [];
  const files: File[] = [];
  let close = (): void => undefined;
  const closed = new Promise<void>((resolve) => {
    close = (): void => {
      if (listening.signal.aborted) return;
      listening.abort();
      watcher?.destroy();
      view.hidden = true;
      under?.removeAttribute("inert");
      strip.replaceChildren();
      urls.forEach((url) => URL.revokeObjectURL(url));
      // Back to the button of the story, wherever the press left the focus
      // (Safari leaves it off a button), or to the dialog's Close where
      // the button is hidden while the cards are worked out anew. Not when
      // the dialog itself closes, which sees to its own.
      if (!options.signal.aborted) {
        const button = domCache.get("wrapped-story");
        (button?.hidden
          ? under?.querySelector<HTMLElement>(".close-btn")
          : button
        )?.focus();
      }
      resolve();
    };
    const signal = listening.signal;
    // Android's Back closes the view before the dialog under it
    const watcher = window.CloseWatcher ? new window.CloseWatcher() : null;
    if (watcher) watcher.onclose = close;
    options.signal.addEventListener("abort", close, { signal });
    back.addEventListener("click", close, { signal });
    // Wherever the focus is, on the page itself after a press beside the
    // slides: ahead of the dialog's own handler, which is the document's
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        // Not the dialog's as well, which would close with the view
        event.preventDefault();
        close();
      },
      { signal, capture: true },
    );
    share.addEventListener(
      "click",
      () => {
        share.disabled = true;
        deliver(files, options)
          .then((outcome) => {
            if (outcome !== "cancelled") {
              showToast(outcome === "shared" ? "Story shared" : "Story saved");
            }
          })
          .catch((error: unknown) => {
            logError(error);
            showToast("Could not save the story. Try again.", "error");
          })
          .finally(() => {
            // Closed meanwhile: the button is the next story's, if any
            if (signal.aborted) return;
            share.disabled = false;
            // A button that is disabled loses the focus to the page
            if (document.activeElement === document.body) share.focus();
          });
      },
      { signal },
    );
  });

  let assets: StoryAssets | undefined;
  try {
    // The slides are set in the page's two typefaces, which a page that
    // showed no figure in the mono one has not fetched yet
    await Promise.all([
      document.fonts.load("760 20px Inter"),
      document.fonts.load('500 20px "IBM Plex Mono"'),
      // And the letters of a name from further east, which come in a file
      // of their own (wrapped.css)
      document.fonts.load("550 32px Inter", names),
    ]).catch(() => undefined);
    const flags = new Map<string, string>();
    for (const country of story.countries) {
      const src = options.flagSrc(country);
      if (src) flags.set(country, src);
    }
    assets = await loadAssets(coverTiles(story), flags, listening.signal);
    for (const [index, slide] of story.slides.entries()) {
      await breathe();
      if (listening.signal.aborted) break;
      const canvas = paintSlide(story, slide, assets);
      const blob = canvas && (await jpegOf(canvas));
      // The canvas is done with: a phone has memory for a few of them
      if (canvas) canvas.width = canvas.height = 0;
      if (!blob) throw new Error("No picture of slide " + slide.id);
      if (listening.signal.aborted) break;
      const number = String(index + 1).padStart(2, "0");
      files.push(
        new File([blob], `${options.fileStem}_story_${number}.jpg`, {
          type: blob.type,
        }),
      );
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const image = images[index];
      if (image) image.src = url;
    }
    if (!listening.signal.aborted) share.disabled = false;
  } catch (error) {
    // Not a view of empty frames: the dialog under it is where to try again
    logError(error);
    showToast(STORY_FAILED_MESSAGE, "error");
    close();
  } finally {
    // The ground of the cover is some megabytes, and nothing else is drawn
    // on it
    for (const tile of [
      ...(assets?.tiles.values() ?? []),
      ...(assets?.elevation.values() ?? []),
    ]) {
      tile.close();
    }
  }
  await closed;
  return true;
}

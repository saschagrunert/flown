/**
 * The story view: what it loads, shows and hands over. The slides
 * themselves are ui/storyArt.ts's, which has tests of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryInput } from "../../../../flown/frontend/features/story";
import type { Airport, PathSegment } from "../../../../flown/frontend/types";
import {
  coverTiles,
  STORY_ELEVATION_URL,
  STORY_IMAGERY_URL,
} from "../../../../flown/frontend/ui/storyArt";
import {
  showStory,
  STORY_FAILED_MESSAGE,
  STORY_GROUND_WAIT_MS,
  STORY_HIDDEN_MESSAGE,
  type StoryOptions,
} from "../../../../flown/frontend/ui/storyViewer";
import { isSmallDevice } from "../../../../flown/frontend/utils/device";
import { logError } from "../../../../flown/frontend/utils/logger";
import { recordCanvas } from "../../canvasRecorder";
import { el, stubCloseWatcher } from "../../testHelpers";

vi.mock("../../../../flown/frontend/utils/logger", () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("../../../../flown/frontend/utils/device", async (original) => ({
  ...(await original<
    typeof import("../../../../flown/frontend/utils/device")
  >()),
  isSmallDevice: vi.fn(() => false),
}));

/** What a slide does in its first step, and when it is given up halfway */
const [firstStep, letGo] = vi.hoisted(() => [vi.fn(), vi.fn()]);
/** Draws a slide, in the second step it takes */
const paintSlide = vi.hoisted(() =>
  vi.fn<
    (
      ...args: Parameters<
        typeof import("../../../../flown/frontend/ui/storyArt").slideSteps
      >
    ) => HTMLCanvasElement | null
  >(),
);
vi.mock("../../../../flown/frontend/ui/storyArt", async (original) => ({
  ...(await original<
    typeof import("../../../../flown/frontend/ui/storyArt")
  >()),
  coverTiles: vi.fn(),
  slideSteps: function* (...args: Parameters<typeof paintSlide>) {
    let done = false;
    try {
      firstStep();
      yield;
      done = true;
      return paintSlide(...args);
    } finally {
      if (!done) letGo();
    }
  },
}));

const HALLE: Airport = {
  name: "EDAQ Halle-Oppin",
  lat: 51.55,
  lon: 11.94,
  code: "EDAQ",
  country: "DE",
};
const PORTOROZ: Airport = {
  name: "LJPZ Portorož",
  lat: 45.47,
  lon: 13.61,
  code: "LJPZ",
  country: "SI",
};

const SEGMENTS: PathSegment[] = [
  {
    path_id: 1,
    coords: [
      [HALLE.lat, HALLE.lon],
      [PORTOROZ.lat, PORTOROZ.lon],
    ],
    altitude_ft: 9000,
    groundspeed_knots: 120,
  },
];

/** A story of three slides: cover, distance and destinations */
const INPUT: StoryInput = {
  year: "2026",
  aircraft: "all",
  stats: {
    total_points: 2,
    num_paths: 1,
    num_airports: 2,
    airport_names: [HALLE.name, PORTOROZ.name],
    num_aircraft: 1,
    aircraft_list: [],
    total_distance_km: 690,
    total_distance_nm: 372.6,
  },
  fleet: [],
  paths: [{ id: 1 }],
  segments: SEGMENTS,
  airports: new Map([HALLE, PORTOROZ].map((entry) => [entry.name, entry])),
  homeBase: HALLE.name,
  newAreaKm2: null,
};

const MARKUP = `
  <div id="wrapped-container">
    <button id="wrapped-story">Story</button>
    <button class="close-btn">Close</button>
  </div>
  <div id="wrapped-story-view" hidden>
    <span id="wrapped-story-count"></span>
    <button id="wrapped-story-share" disabled>
      <span id="wrapped-story-share-label"></span>
    </button>
    <button id="wrapped-story-close">Back</button>
    <div id="wrapped-story-slides" tabindex="0"></div>
  </div>`;

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"/>';

/** What the page asked the network for, and what it got */
interface Network {
  urls: string[];
  /** Answers by a part of the address; the first that fits is taken */
  answers: [part: string, answer: () => Promise<Response>][];
}

const toasts = (): string[] =>
  [...document.querySelectorAll(".toast-notification")].map(
    (toast) => toast.textContent ?? "",
  );

describe("showStory", () => {
  let network: Network;
  let controller: AbortController;
  let bitmaps: { close: ReturnType<typeof vi.fn> }[];
  let objects: Map<string, Blob>;
  let revoked: string[];
  let saved: { name: string; href: string }[];

  const options = (fields: Partial<StoryOptions> = {}): StoryOptions => ({
    fileStem: "flown_2026",
    title: "Flown",
    signal: controller.signal,
    flagSrc: (country) => `flags/${country.toLowerCase()}.svg`,
    ...fields,
  });

  const share = (): HTMLButtonElement =>
    el("wrapped-story-share") as HTMLButtonElement;
  const slides = (): HTMLImageElement[] => [
    ...document.querySelectorAll<HTMLImageElement>(".story-slide"),
  ];
  /** Once every slide is drawn: the button to hand them over is ready */
  const drawn = (): Promise<void> =>
    vi.waitFor(() => expect(share().disabled).toBe(false));

  beforeEach(() => {
    document.body.innerHTML = MARKUP;
    controller = new AbortController();
    recordCanvas();
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(new Blob(["jpeg"], { type: "image/jpeg" })),
    );
    vi.mocked(isSmallDevice).mockReturnValue(false);
    vi.mocked(coverTiles).mockReturnValue([
      [7, 68, 42],
      // Off the west end of the map: the last column stands for it
      [7, -1, 42],
    ]);
    paintSlide.mockImplementation(() => document.createElement("canvas"));
    network = { urls: [], answers: [] };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { signal?: AbortSignal }) => {
        network.urls.push(url);
        const answer = network.answers.find(([part]) => url.includes(part));
        if (answer) return answer[1]();
        if (init?.signal?.aborted) return Promise.reject(new Error("aborted"));
        return Promise.resolve(
          new Response(url.endsWith(".svg") ? SVG : "tile"),
        );
      }),
    );
    bitmaps = [];
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(() => {
        const bitmap = { close: vi.fn(), width: 256, height: 256 };
        bitmaps.push(bitmap);
        return Promise.resolve(bitmap);
      }),
    );
    Object.defineProperty(document, "fonts", {
      value: { load: vi.fn(() => Promise.resolve([])) },
      configurable: true,
    });
    HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve());
    objects = new Map();
    revoked = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:${objects.size}`;
      objects.set(url, blob);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
    saved = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ name: this.download, href: this.getAttribute("href")! });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    controller.abort();
    document.body.innerHTML = "";
    Reflect.deleteProperty(document, "fonts");
    Reflect.deleteProperty(navigator, "share");
    Reflect.deleteProperty(navigator, "canShare");
  });

  it("does not open without its markup, or once it is called off", async () => {
    el("wrapped-story-close").remove();
    expect(await showStory(INPUT, options())).toBe(false);

    document.body.innerHTML = MARKUP;
    controller.abort();
    expect(await showStory(INPUT, options())).toBe(false);
    expect(el("wrapped-story-view").hidden).toBe(true);
    expect(paintSlide).not.toHaveBeenCalled();
  });

  it("says so where the browser hides what a canvas holds", async () => {
    recordCanvas({ pixels: (data) => data.fill(200) });

    expect(await showStory(INPUT, options())).toBe(false);

    expect(toasts()).toEqual([STORY_HIDDEN_MESSAGE]);
    expect(el("wrapped-story-view").hidden).toBe(true);
  });

  it("opens over the dialog with a frame for every slide", async () => {
    el("wrapped-story").focus();

    const closed = showStory(INPUT, options());

    // At once: the slides take a moment each
    const view = el("wrapped-story-view");
    expect(view.hidden).toBe(false);
    expect(el("wrapped-container").hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(el("wrapped-story-close"));
    expect(el("wrapped-story-count").textContent).toBe("3 slides");
    expect(el("wrapped-story-share-label").textContent).toBe("Save all");
    expect(share().disabled).toBe(true);
    expect(slides().map((slide) => slide.alt)).toEqual([
      "Slide 1 of 3: Year in Flight. 2026 1 flight.",
      "Slide 2 of 3: Distance. 373 nautical miles · 690 km. 2% of the way around the Earth. As one line over the globe, heading east.",
      "Slide 3 of 3: Destinations. 2 airports in 2 countries.",
    ]);
    expect(slides().every((slide) => slide.width === 1080)).toBe(true);
    // An empty picture each: one without any shows as a broken image
    for (const slide of slides()) expect(slide.src).toMatch(/^data:image/);

    await drawn();

    expect(slides().map((slide) => slide.getAttribute("src"))).toEqual([
      "blob:2",
      "blob:3",
      "blob:4",
    ]);
    expect(paintSlide).toHaveBeenCalledTimes(3);
    // A canvas is let go as soon as its picture is taken
    for (const { value } of paintSlide.mock.results) {
      expect((value as HTMLCanvasElement).width).toBe(0);
    }
    el("wrapped-story-close").click();
    expect(await closed).toBe(true);
  });

  it("loads the typefaces of the slides, with the letters of the names", async () => {
    const closed = showStory(INPUT, options());
    await drawn();

    const load = vi.mocked(document.fonts.load);
    expect(load).toHaveBeenCalledWith("760 20px Inter");
    expect(load).toHaveBeenCalledWith('500 20px "IBM Plex Mono"');
    expect(load).toHaveBeenCalledWith(
      "550 32px Inter",
      "EDAQ Halle-OppinLJPZ Portorož",
    );
    controller.abort();
    await closed;
  });

  it("draws the slides without a typeface that does not load", async () => {
    vi.mocked(document.fonts.load).mockRejectedValue(new Error("offline"));

    const closed = showStory(INPUT, options());
    await drawn();

    expect(paintSlide).toHaveBeenCalledTimes(3);
    controller.abort();
    await closed;
  });

  it("draws the slides without a typeface that never answers", async () => {
    vi.useFakeTimers();
    vi.mocked(document.fonts.load).mockReturnValue(new Promise(() => {}));

    const closed = showStory(INPUT, options());
    await vi.advanceTimersByTimeAsync(STORY_GROUND_WAIT_MS - 1);
    expect(paintSlide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);

    expect(paintSlide).toHaveBeenCalledTimes(3);
    controller.abort();
    await closed;
  });

  it("draws the slides with the flags and the ground of the cover", async () => {
    const closed = showStory(INPUT, options());
    await drawn();

    expect(network.urls.sort()).toEqual(
      [
        "flags/de.svg",
        "flags/si.svg",
        ...[STORY_IMAGERY_URL, STORY_ELEVATION_URL].flatMap((template) =>
          ["68", "127"].map((column) =>
            template
              .replace("{z}", "7")
              .replace("{x}", column)
              .replace("{y}", "42"),
          ),
        ),
      ].sort(),
    );
    const [, , assets] = paintSlide.mock.calls[0]!;
    expect([...assets!.flags.keys()]).toEqual(["DE", "SI"]);
    expect([...assets!.tiles.keys()]).toEqual(["7/68/42", "7/-1/42"]);
    expect([...assets!.elevation.keys()]).toEqual(["7/68/42", "7/-1/42"]);
    // A tile is taken as it is: no colour of the elevation may change
    expect(createImageBitmap).toHaveBeenCalledWith(expect.anything(), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
    // The ground is let go once the slides are drawn
    expect(bitmaps).toHaveLength(4);
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce();
    controller.abort();
    await closed;
  });

  it("gives a flag the size a canvas needs to draw it", async () => {
    network.answers.push([
      "si.svg",
      () => Promise.resolve(new Response('<svg width="4" height="3"/>')),
    ]);

    const closed = showStory(INPUT, options());
    await drawn();

    const [german, slovene] = await Promise.all(
      [...objects.values()].slice(0, 2).map((blob) => blob.text()),
    );
    expect(german).toBe(
      '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"/>',
    );
    // One that says its size keeps it
    expect(slovene).toBe('<svg width="4" height="3"/>');
    expect(revoked).toEqual(expect.arrayContaining(["blob:0", "blob:1"]));
    controller.abort();
    await closed;
  });

  it("goes without what does not arrive", async () => {
    const gone = (): Promise<Response> =>
      Promise.resolve(new Response("", { status: 503 }));
    const offline = (): Promise<Response> =>
      Promise.reject(new Error("offline"));
    network.answers.push(
      ["de.svg", gone],
      ["si.svg", offline],
      // Of the imagery and of the elevation, which name their tiles apart
      ["/68.", gone],
      ["/68/", gone],
      ["/127.", offline],
      ["/127/", offline],
    );

    const closed = showStory(INPUT, options());
    await drawn();

    const [, , assets] = paintSlide.mock.calls[0]!;
    expect(assets!.flags.size).toBe(0);
    expect(assets!.tiles.size).toBe(0);
    expect(assets!.elevation.size).toBe(0);
    expect(toasts()).toEqual([]);
    controller.abort();
    await closed;
  });

  it("asks for no flag the site does not have", async () => {
    const closed = showStory(INPUT, options({ flagSrc: () => null }));
    await drawn();

    expect(network.urls.some((url) => url.endsWith(".svg"))).toBe(false);
    controller.abort();
    await closed;
  });

  it("draws the cover without a ground that takes too long", async () => {
    vi.useFakeTimers();
    // The tile servers do not answer until they are given up on, and
    // neither does the site for one of the flags
    const hanging = (url: string, init?: { signal?: AbortSignal }) =>
      url.endsWith("de.svg")
        ? Promise.resolve(new Response(SVG))
        : new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            ),
          );
    vi.stubGlobal("fetch", vi.fn(hanging));

    const closed = showStory(INPUT, options());
    await vi.advanceTimersByTimeAsync(STORY_GROUND_WAIT_MS - 1);
    expect(paintSlide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);

    expect(share().disabled).toBe(false);
    const [, , assets] = paintSlide.mock.calls[0]!;
    expect([...assets!.flags.keys()]).toEqual(["DE"]);
    expect(assets!.tiles.size).toBe(0);
    controller.abort();
    await closed;
  });

  describe("closes", () => {
    it("on Back, and gives the dialog back as it was", async () => {
      // Wherever the press left the focus: Safari leaves it off a button
      const closed = showStory(INPUT, options());
      await drawn();

      el("wrapped-story-close").click();

      expect(await closed).toBe(true);
      expect(el("wrapped-story-view").hidden).toBe(true);
      expect(el("wrapped-container").hasAttribute("inert")).toBe(false);
      expect(slides()).toEqual([]);
      expect(document.activeElement).toBe(el("wrapped-story"));
      expect(revoked).toEqual(
        expect.arrayContaining(["blob:2", "blob:3", "blob:4"]),
      );
      // Its buttons are no longer the story's
      share().click();
      expect(saved).toEqual([]);
    });

    it("with the focus in the dialog where its button is hidden", async () => {
      const closed = showStory(INPUT, options());
      await drawn();
      // The cards are being worked out anew behind the view
      el("wrapped-story").hidden = true;

      el("wrapped-story-close").click();

      expect(await closed).toBe(true);
      expect(document.activeElement).toBe(
        document.querySelector("#wrapped-container .close-btn"),
      );
    });

    it("on Escape, which the dialog under it does not get", async () => {
      // The dialog listens on the document, as it did before the view opened
      const dialogs: boolean[] = [];
      const dialog = (event: KeyboardEvent): void => {
        if (event.key === "Escape") dialogs.push(event.defaultPrevented);
      };
      document.addEventListener("keydown", dialog);
      const closed = showStory(INPUT, options());
      const other = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      el("wrapped-story-slides").dispatchEvent(other);
      expect(el("wrapped-story-view").hidden).toBe(false);
      expect(other.defaultPrevented).toBe(false);

      // With the focus on the page itself, after a press beside the slides
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(escape);
      document.removeEventListener("keydown", dialog);

      expect(escape.defaultPrevented).toBe(true);
      expect(dialogs).toEqual([true]);
      expect(await closed).toBe(true);
      expect(el("wrapped-story-view").hidden).toBe(true);
    });

    it("on Android's Back, before the dialog does", async () => {
      const watcher = stubCloseWatcher();
      const closed = showStory(INPUT, options());

      expect(watcher.press()).toBe(true);

      expect(await closed).toBe(true);
      expect(el("wrapped-story-view").hidden).toBe(true);
      // And is no longer watched
      expect(watcher.press()).toBe(false);
    });

    it("while the typefaces come, and asks for no ground after that", async () => {
      let arrive = (): void => {};
      vi.mocked(document.fonts.load).mockReturnValue(
        new Promise((resolve) => (arrive = () => resolve([]))),
      );
      const closed = showStory(INPUT, options());

      controller.abort();
      arrive();

      expect(await closed).toBe(true);
      await new Promise((resolve) => setTimeout(resolve));
      expect(fetch).not.toHaveBeenCalled();
      expect(paintSlide).not.toHaveBeenCalled();
    });

    it("at once, while a slide that never comes is drawn", async () => {
      vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(
        () => undefined,
      );
      const closed = showStory(INPUT, options());
      await vi.waitFor(() => expect(paintSlide).toHaveBeenCalled());

      el("wrapped-story-close").click();

      expect(await closed).toBe(true);
      expect(toasts()).toEqual([]);
    });

    it("with its button without leaving a Back behind that does nothing", async () => {
      const watcher = stubCloseWatcher();
      const closed = showStory(INPUT, options());
      await drawn();

      el("wrapped-story-close").click();
      await closed;

      expect(watcher.press()).toBe(false);
    });

    it("in the middle of a slide, which is not finished", async () => {
      // At the first step of the second
      firstStep
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => controller.abort());

      await showStory(INPUT, options());

      await vi.waitFor(() => expect(letGo).toHaveBeenCalledOnce());
      expect(firstStep).toHaveBeenCalledTimes(2);
      expect(paintSlide).toHaveBeenCalledTimes(1);
    });

    it("when the dialog closes, in the middle of drawing", async () => {
      paintSlide.mockImplementationOnce(() => {
        controller.abort();
        return document.createElement("canvas");
      });

      expect(await showStory(INPUT, options())).toBe(true);

      expect(el("wrapped-story-view").hidden).toBe(true);
      expect(paintSlide).toHaveBeenCalledTimes(1);
      expect(slides()).toEqual([]);
      expect(share().disabled).toBe(true);
      expect(toasts()).toEqual([]);
      // The focus is the dialog's to put back, not the story's
      expect(document.activeElement).toBe(el("wrapped-story-close"));
      for (const bitmap of bitmaps) {
        expect(bitmap.close).toHaveBeenCalledOnce();
      }
    });
  });

  it("closes and says so when a slide cannot be drawn", async () => {
    paintSlide
      .mockImplementationOnce(() => document.createElement("canvas"))
      .mockImplementationOnce(() => null);

    expect(await showStory(INPUT, options())).toBe(true);

    expect(toasts()).toEqual([STORY_FAILED_MESSAGE]);
    expect(logError).toHaveBeenCalledWith(
      new Error("No picture of slide distance"),
    );
    expect(el("wrapped-story-view").hidden).toBe(true);
    expect(el("wrapped-container").hasAttribute("inert")).toBe(false);
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("closes and says so when the canvas gives no picture", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(null),
    );

    expect(await showStory(INPUT, options())).toBe(true);

    expect(toasts()).toEqual([STORY_FAILED_MESSAGE]);
  });

  describe("hands the slides over", () => {
    it("as one archive where files cannot be shared", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const closed = showStory(INPUT, options());
      await vi.advanceTimersByTimeAsync(100);
      expect(share().disabled).toBe(false);

      share().focus();
      share().click();
      expect(share().disabled).toBe(true);
      // A browser takes the focus off a button that is disabled
      share().blur();
      expect(document.activeElement).toBe(document.body);
      await vi.advanceTimersByTimeAsync(100);

      // Back on it, so the keys go on from there
      expect(document.activeElement).toBe(share());
      expect(saved).toEqual([{ name: "flown_2026_story.zip", href: "blob:5" }]);
      const archive = objects.get("blob:5")!;
      expect(archive.type).toBe("application/zip");
      const names = new TextDecoder("latin1").decode(
        await archive.arrayBuffer(),
      );
      for (const number of ["01", "02", "03"]) {
        expect(names).toContain(`flown_2026_story_${number}.jpg`);
      }
      expect(toasts()).toEqual(["Story saved"]);
      expect(share().disabled).toBe(false);
      // The link is taken off the page, and its archive let go in time
      expect(document.querySelector("a[download]")).toBeNull();
      expect(revoked).not.toContain("blob:5");
      await vi.advanceTimersByTimeAsync(10000);
      expect(revoked).toContain("blob:5");
      controller.abort();
      await closed;
      vi.useRealTimers();
    });

    /** A phone whose share sheet answers with `answer` */
    const phone = (
      answer: () => Promise<void>,
      takesFiles = true,
    ): ReturnType<typeof vi.fn> => {
      vi.mocked(isSmallDevice).mockReturnValue(true);
      const shareFiles = vi.fn(answer);
      Object.defineProperty(navigator, "share", {
        value: shareFiles,
        configurable: true,
      });
      Object.defineProperty(navigator, "canShare", {
        value: vi.fn(() => takesFiles),
        configurable: true,
      });
      return shareFiles;
    };
    const handedOver = (): Promise<void> =>
      vi.waitFor(() => expect(share().disabled).toBe(false));

    it("to the share sheet of a phone", async () => {
      const shareFiles = phone(() => Promise.resolve());
      const closed = showStory(INPUT, options());
      expect(el("wrapped-story-share-label").textContent).toBe("Share");
      await drawn();

      share().click();
      await handedOver();

      const [{ files, title }] = shareFiles.mock.calls[0] as [
        { files: File[]; title: string },
      ];
      expect(title).toBe("Flown");
      expect(files.map((file) => [file.name, file.type])).toEqual([
        ["flown_2026_story_01.jpg", "image/jpeg"],
        ["flown_2026_story_02.jpg", "image/jpeg"],
        ["flown_2026_story_03.jpg", "image/jpeg"],
      ]);
      expect(toasts()).toEqual(["Story shared"]);
      expect(saved).toEqual([]);
      controller.abort();
      await closed;
    });

    it("to nobody when the share sheet is dismissed", async () => {
      phone(() => Promise.reject(new DOMException("dismissed", "AbortError")));
      const closed = showStory(INPUT, options());
      await drawn();

      // The focus went on meanwhile: it is left where it is
      share().click();
      el("wrapped-story-close").focus();
      await handedOver();

      expect(document.activeElement).toBe(el("wrapped-story-close"));
      expect(toasts()).toEqual([]);
      expect(saved).toEqual([]);
      controller.abort();
      await closed;
    });

    it("without a say on the button once the view is closed", async () => {
      let dismiss = (): void => {};
      phone(() => new Promise((resolve) => (dismiss = resolve)));
      const closed = showStory(INPUT, options());
      await drawn();
      share().click();
      expect(share().disabled).toBe(true);

      // The dialog closes under the share sheet, which answers after it
      controller.abort();
      await closed;
      dismiss();
      await new Promise((resolve) => setTimeout(resolve));

      // As the next story will find it: not open for slides it has not got
      expect(share().disabled).toBe(true);
      expect(toasts()).toEqual(["Story shared"]);
    });

    it("as an archive when the share sheet fails or takes no files", async () => {
      phone(() => Promise.reject(new Error("no app")));
      const closed = showStory(INPUT, options());
      await drawn();
      share().click();
      await handedOver();
      expect(saved.map(({ name }) => name)).toEqual(["flown_2026_story.zip"]);
      expect(toasts()).toEqual(["Story saved"]);

      const shareFiles = phone(() => Promise.resolve(), false);
      share().click();
      await vi.waitFor(() => expect(saved).toHaveLength(2));
      expect(shareFiles).not.toHaveBeenCalled();
      controller.abort();
      await closed;
    });

    it("and says so when they cannot be saved", async () => {
      const closed = showStory(INPUT, options());
      await drawn();
      const failure = new Error("no memory");
      vi.spyOn(File.prototype, "arrayBuffer").mockRejectedValue(failure);

      share().click();
      await handedOver();

      expect(logError).toHaveBeenCalledWith(failure);
      expect(toasts()).toEqual(["Could not save the story. Try again."]);
      expect(saved).toEqual([]);

      // Gone with the try that works
      vi.mocked(File.prototype.arrayBuffer).mockResolvedValue(
        new ArrayBuffer(1),
      );
      share().click();
      await handedOver();
      expect(
        document.querySelector(".toast-visible")?.textContent ?? "",
      ).not.toContain("Could not save");
      controller.abort();
      await closed;
    });
  });
});

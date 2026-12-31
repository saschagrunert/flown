/**
 * What the story view does for its films: when it offers them, what it
 * loads their ground from and how it hands one over. The slides beside
 * them are mocked, and so are the tiles (see storyFilmView.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryInput } from "../../../../flown/frontend/features/story";
import { storyFilms } from "../../../../flown/frontend/features/storyFilms";
import { filmEncoding } from "../../../../flown/frontend/ui/filmRecorder";
import {
  filmTiles,
  type FilmTileOptions,
} from "../../../../flown/frontend/ui/storyFilmView";
import { showStory } from "../../../../flown/frontend/ui/storyViewer";
import { showToast } from "../../../../flown/frontend/utils/toast";

vi.mock("../../../../flown/frontend/features/story", () => ({
  buildStory: () => ({
    slides: [{ id: "cover", label: "", figure: "", unit: "", notes: [] }],
    airports: [],
    countries: [],
  }),
}));
vi.mock("../../../../flown/frontend/features/storyFilms");
vi.mock("../../../../flown/frontend/ui/filmRecorder");
vi.mock("../../../../flown/frontend/ui/storyFilmView");
vi.mock("../../../../flown/frontend/ui/storyArt", async (original) => ({
  ...(await original<object>()),
  coverTiles: () => [],
  // eslint-disable-next-line require-yield
  slideSteps: function* () {
    return {
      toBlob: (done: (blob: Blob) => void) => done(new Blob(["slide"])),
    };
  },
}));
vi.mock("../../../../flown/frontend/utils/toast");
vi.mock("../../../../flown/frontend/utils/logger");

const ENCODING = { codec: "avc1.640028", width: 1080, height: 1920 };
const FILM = new File(["film"], "flown_2026_home.mp4", { type: "video/mp4" });
let closing: AbortController;
let shown: Promise<boolean>;

const byId = (id: string): HTMLElement => document.getElementById(id)!;
const count = (): string => byId("wrapped-story-count").textContent ?? "";

/** Open the view, and wait until it is done with its slides and films */
async function open(): Promise<FilmTileOptions | undefined> {
  shown = showStory({} as StoryInput, {
    fileStem: "flown_2026",
    title: "2026",
    signal: closing.signal,
    flagSrc: () => null,
  });
  const share = byId("wrapped-story-share") as HTMLButtonElement;
  await vi.waitFor(() => expect(share.disabled).toBe(false));
  await new Promise((resolve) => setTimeout(resolve));
  return vi.mocked(filmTiles).mock.lastCall?.[1];
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = `
    <div id="wrapped-container"></div>
    <div id="wrapped-story-view" hidden>
      <span id="wrapped-story-count"></span>
      <button id="wrapped-story-share"></button>
      <button id="wrapped-story-close"></button>
      <div id="wrapped-story-slides"></div>
    </div>`;
  closing = new AbortController();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: () => Promise.resolve([]) },
  });
  URL.createObjectURL = vi.fn(() => "blob:made");
  URL.revokeObjectURL = vi.fn();
  vi.mocked(filmEncoding).mockResolvedValue(ENCODING);
  vi.mocked(storyFilms).mockReturnValue([]);
  vi.mocked(filmTiles).mockReturnValue([
    document.createElement("section"),
    document.createElement("section"),
  ]);
});
afterEach(async () => {
  closing.abort();
  await shown;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the films of the story view", () => {
  it("come after the slides", async () => {
    const options = await open();
    expect(
      [...byId("wrapped-story-slides").children].map(({ tagName }) => tagName),
    ).toEqual(["IMG", "SECTION", "SECTION"]);
    expect(count()).toBe("1 slides, 2 videos");
    expect(options).toMatchObject({
      fileStem: "flown_2026",
      encoding: ENCODING,
      handOver: "Save video",
    });
    expect(options!.signal.aborted).toBe(false);
    closing.abort();
    expect(options!.signal.aborted).toBe(true);
  });

  it("are not offered where the browser cannot make them", async () => {
    vi.mocked(filmEncoding).mockResolvedValue(null);
    await open();
    expect(filmTiles).not.toHaveBeenCalled();
    expect(count()).toBe("1 slides");
  });

  it("leave the slides alone when something is wrong with them", async () => {
    vi.mocked(storyFilms).mockImplementation(() => {
      throw new Error("No such flight");
    });
    await open();
    expect(byId("wrapped-story-view").hidden).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    expect(count()).toBe("1 slides");
  });

  it("lie on tiles of three servers, as many as answer", async () => {
    const { loadGround } = (await open())!;
    const picture = { close: vi.fn() };
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(picture));
    const fetched = vi.fn((url: string) => {
      if (url.endsWith("/planet")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ tiles: ["https://map.test/v1/{z}/{x}/{y}.pbf"] }),
        });
      }
      if (url.endsWith("/2.jpg"))
        return Promise.reject(new TypeError("Offline"));
      return Promise.resolve({
        ok: !url.includes("/3/"),
        blob: () => Promise.resolve(new Blob()),
        arrayBuffer: () => Promise.resolve(new Uint8Array([7]).buffer),
      });
    });
    vi.stubGlobal("fetch", fetched);
    const ground = await loadGround(
      [
        [4, 1, 5],
        [4, 2, 5],
      ],
      [[4, 17, 5]],
      [
        [14, 1, 5],
        [14, 3, 5],
      ],
    );
    expect([...ground.tiles.keys()]).toEqual(["4/1/5"]);
    // The first column again, once around the world
    expect([...ground.elevation]).toEqual([["4/17/5", picture]]);
    expect(fetched.mock.calls.flat()).toContainEqual(
      expect.stringMatching(/terrarium\/4\/1\/5\.png$/),
    );
    expect([...ground.map]).toEqual([["14/1/5", new Uint8Array([7])]]);
  });

  it("keep the map without the tile that was given up halfway", async () => {
    const { loadGround } = (await open())!;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ tiles: ["https://map.test/v1/{z}/{x}/{y}.pbf"] }),
          arrayBuffer: () =>
            url.includes("/3/")
              ? Promise.reject(new DOMException("Too slow", "AbortError"))
              : Promise.resolve(new Uint8Array([7]).buffer),
        }),
      ),
    );
    const { map } = await loadGround(
      [],
      [],
      [
        [14, 1, 5],
        [14, 3, 5],
      ],
    );
    expect([...map.keys()]).toEqual(["14/1/5"]);
  });

  it("do without a map whose server does not answer", async () => {
    const { loadGround } = (await open())!;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Offline")));
    const { map } = await loadGround([], [], [[14, 1, 5]]);
    expect(map.size).toBe(0);
  });

  it("are saved as the file they are, not as an archive", async () => {
    const { deliver } = (await open())!;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    await deliver(FILM);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
      "flown_2026_home.mp4",
    );
    expect(URL.createObjectURL).toHaveBeenLastCalledWith(FILM);
    expect(showToast).toHaveBeenCalledWith("Video saved");
  });
});

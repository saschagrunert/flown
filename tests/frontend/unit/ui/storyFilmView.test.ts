import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryFilm } from "../../../../flown/frontend/features/storyFilms";
import { recordFilm } from "../../../../flown/frontend/ui/filmRecorder";
import { makeStoryFilm } from "../../../../flown/frontend/ui/storyFilm";
import {
  FILM_FAILED_MESSAGE,
  filmTiles,
  type FilmTileOptions,
} from "../../../../flown/frontend/ui/storyFilmView";
import { showToast } from "../../../../flown/frontend/utils/toast";

vi.mock("../../../../flown/frontend/ui/filmRecorder");
vi.mock("../../../../flown/frontend/ui/storyFilm");
vi.mock("../../../../flown/frontend/utils/toast");
vi.mock("../../../../flown/frontend/utils/logger");

const FILMS = [
  { id: "replay", name: "Replay of 2026", about: "38 flights" },
  { id: "home", name: "Traffic at EDAQ", about: "7 rounds" },
] as unknown as StoryFilm[];

const renderer = {
  seconds: 19,
  canvas: document.createElement("canvas"),
  draw: vi.fn(),
  destroy: vi.fn(),
};
const release = vi.fn(() => Promise.resolve());
const request = vi.fn(() => Promise.resolve({ release }));
const deliver = vi.fn(() => Promise.resolve());
let closing: AbortController;

function tilesOf(fields: Partial<FilmTileOptions> = {}) {
  const tiles = filmTiles(FILMS, {
    fileStem: "flown_2026",
    encoding: { codec: "avc1.640028", width: 1080, height: 1920 },
    flags: new Map(),
    loadGround: vi.fn(),
    handOver: "Share video",
    deliver,
    signal: closing.signal,
    ...fields,
  });
  document.body.replaceChildren(...tiles);
  const buttons = [...document.querySelectorAll("button")];
  return { tiles, buttons };
}

beforeEach(() => {
  vi.clearAllMocks();
  closing = new AbortController();
  vi.mocked(makeStoryFilm).mockResolvedValue(renderer);
  vi.mocked(recordFilm).mockResolvedValue(
    new Blob(["film"], { type: "video/mp4" }),
  );
  URL.createObjectURL = vi.fn(() => "blob:film");
  URL.revokeObjectURL = vi.fn();
  Object.defineProperty(navigator, "wakeLock", {
    configurable: true,
    value: { request },
  });
});

describe("the films of the story view", () => {
  it("are a tile each that says what it would make", () => {
    const { tiles, buttons } = tilesOf();
    expect(tiles.map((tile) => tile.getAttribute("aria-label"))).toEqual([
      "Replay of 2026",
      "Traffic at EDAQ",
    ]);
    expect(tiles[0]!.textContent).toContain("38 flights");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Make video",
      "Make video",
    ]);
    expect(makeStoryFilm).not.toHaveBeenCalled();
  });

  it("show how far one is, and keep the others waiting", async () => {
    let finish = (_: null): void => undefined;
    vi.mocked(recordFilm).mockImplementation((_film, _encoding, _go, tell) => {
      tell(0.439);
      return new Promise((resolve) => (finish = resolve));
    });
    const { tiles, buttons } = tilesOf();
    buttons[0]!.click();
    await vi.waitFor(() =>
      expect(buttons[0]!.textContent).toBe("Making video, 43%"),
    );
    expect(buttons.every((button) => button.disabled)).toBe(true);
    expect(tiles[0]!.contains(renderer.canvas)).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith("screen");
    // A browser lets go of the lock of a hidden page
    document.dispatchEvent(new Event("visibilitychange"));
    expect(request).toHaveBeenCalledTimes(2);
    finish(null);
    await vi.waitFor(() => expect(buttons[1]!.disabled).toBe(false));
    expect(release).toHaveBeenCalledOnce();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(request).toHaveBeenCalledTimes(2);
    expect(renderer.destroy).toHaveBeenCalledOnce();
  });

  it("play it once it is made, and hand it over when asked", async () => {
    const { tiles, buttons } = tilesOf();
    tiles[1]!.querySelector("h3")!.click();
    await vi.waitFor(() => expect(buttons[1]!.textContent).toBe("Share video"));
    const video = tiles[1]!.querySelector("video")!;
    expect([video.src, video.muted, video.loop, video.controls]).toEqual([
      "blob:film",
      true,
      true,
      true,
    ]);
    expect(deliver).not.toHaveBeenCalled();
    buttons[1]!.click();
    expect(buttons[1]!.disabled).toBe(true);
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "flown_2026_home.mp4",
        type: "video/mp4",
      }),
    );
    await vi.waitFor(() => expect(buttons[1]!.disabled).toBe(false));
    // Made once
    expect(recordFilm).toHaveBeenCalledOnce();
    closing.abort();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:film");
  });

  it("can be asked again after one failed", async () => {
    vi.mocked(makeStoryFilm).mockRejectedValueOnce(new Error("No WebGL 2"));
    const { tiles, buttons } = tilesOf();
    buttons[0]!.click();
    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(FILM_FAILED_MESSAGE, "error"),
    );
    expect(buttons[0]!.textContent).toBe("Make video");
    expect(buttons[0]!.disabled).toBe(false);
    expect(tiles[0]!.textContent).toContain("Replay of 2026");
    buttons[0]!.click();
    await vi.waitFor(() => expect(buttons[0]!.textContent).toBe("Share video"));
  });

  it("are given up as the view closes", async () => {
    vi.mocked(makeStoryFilm).mockImplementationOnce(() => {
      closing.abort();
      return Promise.resolve(renderer);
    });
    const { buttons } = tilesOf();
    buttons[0]!.click();
    await vi.waitFor(() => expect(renderer.destroy).toHaveBeenCalledOnce());
    expect(recordFilm).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("are made with a screen that may go dark as well", async () => {
    request.mockRejectedValueOnce(new DOMException("Low battery"));
    const { buttons } = tilesOf({ handOver: "Save video" });
    buttons[0]!.click();
    await vi.waitFor(() => expect(buttons[0]!.textContent).toBe("Save video"));
  });
});

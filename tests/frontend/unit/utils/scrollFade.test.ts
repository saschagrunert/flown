/**
 * The classes of a container that scrolls (utils/scrollFade.ts): the fade at
 * its bottom edge and the press on its scrollbar hang on them
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchScrollEnd } from "../../../../flown/frontend/utils/scrollFade";

/** What the observer calls as a box it watches changes its size */
let resized: () => void;
let observed: Element[];
const disconnect = vi.fn();

/** A container of two groups that shows 400 of its `content` pixels */
function columnOf(content: number) {
  const column = document.createElement("nav");
  column.className = "control-column is-at-end";
  column.append(document.createElement("div"), document.createElement("div"));
  const size = { content };
  Object.defineProperty(column, "scrollHeight", { get: () => size.content });
  Object.defineProperty(column, "clientHeight", { value: 400 });
  return {
    column,
    size,
    has: (name: string) => column.classList.contains(name),
    scrollTo: (top: number) => {
      column.scrollTop = top;
      column.dispatchEvent(new Event("scroll"));
    },
  };
}

beforeEach(() => {
  observed = [];
  disconnect.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect = disconnect;
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(element: Element): void {
        observed.push(element);
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const nextFrame = (): Promise<number> =>
  new Promise((resolve) => requestAnimationFrame(resolve));

describe("watchScrollEnd", () => {
  it("says of a container with more than it shows where it stands", () => {
    const { column, has, scrollTo } = columnOf(500);
    watchScrollEnd(column);
    expect(has("is-at-end")).toBe(false);
    expect(has("is-scrollable")).toBe(true);

    // At its end it still has a scrollbar, which leads back up
    scrollTo(100);
    expect(has("is-at-end")).toBe(true);
    expect(has("is-scrollable")).toBe(true);

    scrollTo(20);
    expect(has("is-at-end")).toBe(false);
  });

  it("leaves one that shows everything without a scrollbar to press", () => {
    // A pixel over is the rounding of two fractional heights
    for (const content of [400, 401]) {
      const { column, has } = columnOf(content);
      watchScrollEnd(column);
      expect(has("is-at-end")).toBe(true);
      expect(has("is-scrollable")).toBe(false);
    }
  });

  it("follows a group that folds and unfolds in a column as tall as before", async () => {
    const { column, size, has } = columnOf(500);
    watchScrollEnd(column, column.children);
    expect(observed).toEqual([column, ...column.children]);

    size.content = 400;
    resized();
    // Not in the observer's round, where a class that changes the width of
    // the column is an error in WebKit
    expect(has("is-scrollable")).toBe(true);
    await nextFrame();
    expect(has("is-at-end")).toBe(true);
    expect(has("is-scrollable")).toBe(false);

    size.content = 500;
    resized();
    await nextFrame();
    expect(has("is-at-end")).toBe(false);
    expect(has("is-scrollable")).toBe(true);
  });

  it("stops following", () => {
    const { column, size, has } = columnOf(400);
    watchScrollEnd(column).stop();
    expect(disconnect).toHaveBeenCalledOnce();

    size.content = 500;
    column.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(has("is-scrollable")).toBe(false);
  });
});

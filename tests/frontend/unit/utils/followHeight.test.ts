/**
 * Heights kept in custom properties (utils/followHeight.ts), where its
 * callers' own tests do not reach: the frame that is asked for once, and
 * the one that is still asked for as it stops
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  afterResize,
  followHeight,
} from "../../../../flown/frontend/utils/followHeight";

const PROPERTY = "--test-h";
const property = (): string =>
  document.documentElement.style.getPropertyValue(PROPERTY);

/** What the observer calls as the element changed its size */
let resized: () => void;
const disconnect = vi.fn();
/** The frames asked for and not yet run or cancelled */
const frames = new Map<number, FrameRequestCallback>();
let lastFrame = 0;

function nextFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
}

function elementOf(height: number): HTMLElement {
  const element = document.createElement("div");
  vi.spyOn(element, "offsetHeight", "get").mockReturnValue(height);
  return element;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect = disconnect;
      observe(): void {}
      constructor(callback: () => void) {
        resized = callback;
      }
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++lastFrame, callback);
    return lastFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => {
  vi.unstubAllGlobals();
  disconnect.mockClear();
  frames.clear();
  document.documentElement.style.removeProperty(PROPERTY);
});

describe("afterResize", () => {
  it("measures once a frame, however often the element changed", () => {
    const measure = vi.fn();
    afterResize([document.createElement("div")], measure);

    resized();
    resized();
    expect(measure).not.toHaveBeenCalled();
    nextFrame();
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it("cancels the frame it asked for as it stops", () => {
    const measure = vi.fn();
    const stop = afterResize([document.createElement("div")], measure);

    resized();
    stop();
    nextFrame();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(measure).not.toHaveBeenCalled();
  });

  it("does nothing without a ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    expect(() =>
      afterResize([document.createElement("div")], vi.fn())(),
    ).not.toThrow();
  });
});

describe("followHeight", () => {
  it("keeps the last height of an element that is hidden", () => {
    const element = elementOf(120);
    followHeight(element, PROPERTY, new AbortController().signal);
    resized();
    nextFrame();
    expect(property()).toBe("120px");

    vi.spyOn(element, "offsetHeight", "get").mockReturnValue(0);
    resized();
    nextFrame();
    expect(property()).toBe("120px");
  });

  it("stops with the signal and leaves the property", () => {
    const lifetime = new AbortController();
    followHeight(elementOf(120), PROPERTY, lifetime.signal);
    resized();
    nextFrame();

    resized();
    lifetime.abort();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
    expect(property()).toBe("120px");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { keepAwake } from "../../../../flown/frontend/ui/wakeLock";

const settle = (): Promise<void> => new Promise((done) => setTimeout(done));

describe("keepAwake", () => {
  const release = vi.fn(() => Promise.resolve());
  const request = vi.fn(() => Promise.resolve({ release }));
  const show = (hidden: boolean): void => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    document.dispatchEvent(new Event("visibilitychange"));
  };

  afterEach(() => {
    keepAwake(false);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("holds the screen on from play to pause, and again once the page shows", async () => {
    vi.stubGlobal("navigator", { wakeLock: { request } });
    keepAwake(true);
    keepAwake(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("screen");

    // The browser let go of it
    show(true);
    expect(request).toHaveBeenCalledTimes(1);
    show(false);
    expect(request).toHaveBeenCalledTimes(2);

    keepAwake(false);
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    show(true);
    show(false);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does without where it is refused, or there is none", async () => {
    vi.stubGlobal("navigator", {
      wakeLock: { request: () => Promise.reject(new Error("low battery")) },
    });
    keepAwake(true);
    keepAwake(false);
    vi.stubGlobal("navigator", {});
    keepAwake(true);
    keepAwake(false);
    await settle();
  });
});

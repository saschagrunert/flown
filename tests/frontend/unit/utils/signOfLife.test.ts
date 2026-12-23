import { afterEach, describe, expect, it, vi } from "vitest";

describe("signOfLife", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("reports at most once a second, and not at all without a listener", async () => {
    const { onSignOfLife, signOfLife } =
      await import("../../../../flown/frontend/utils/signOfLife");
    const clock = vi.spyOn(performance, "now").mockReturnValue(5000);
    const report = vi.fn();
    expect(() => signOfLife()).not.toThrow();

    onSignOfLife(report);
    signOfLife();
    signOfLife();
    expect(report).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(5999);
    signOfLife();
    expect(report).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(6000);
    signOfLife();
    expect(report).toHaveBeenCalledTimes(2);
  });
});

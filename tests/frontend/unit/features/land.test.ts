import { describe, expect, it } from "vitest";
import { isLand } from "../../../../flown/frontend/features/land";

describe("isLand", () => {
  it("tells the continents from the oceans", () => {
    for (const [lat, lon] of [
      [51.5, 11.9], // Germany
      [40, -100], // Kansas
      [-25, 135], // Australia
      [-85, 0], // Antarctica
    ] as const) {
      expect(isLand(lat, lon), `${lat}, ${lon}`).toBe(true);
    }
    for (const [lat, lon] of [
      [30, -40], // the Atlantic
      [0, -150], // the Pacific
      [-40, 80], // the Indian Ocean
    ] as const) {
      expect(isLand(lat, lon), `${lat}, ${lon}`).toBe(false);
    }
  });

  it("takes a longitude past either end of the map", () => {
    expect(isLand(51.5, 11.9 + 360)).toBe(true);
    expect(isLand(51.5, 11.9 - 360)).toBe(true);
    expect(isLand(30, -40 - 720)).toBe(false);
  });

  it("answers for the poles and beyond them with their last row", () => {
    expect(isLand(90, 0)).toBe(isLand(89, 0));
    expect(isLand(-90, 0)).toBe(true);
    expect(isLand(-120, 0)).toBe(true);
    expect(isLand(120, 0)).toBe(isLand(89, 0));
  });
});

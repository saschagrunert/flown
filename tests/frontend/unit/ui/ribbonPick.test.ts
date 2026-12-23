/**
 * How near a point of the map is to a ribbon as the map draws it. The mock
 * map projects flat, so where a ribbon is drawn is worked out here with the
 * chase camera's own projection; against the real map's pixels it is
 * checked in tests/e2e/3d-relief.spec.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Map as MapLibreMap, MapGeoJSONFeature, Point } from "maplibre-gl";
import { ribbonsNear } from "../../../../flown/frontend/ui/ribbonPick";
import { projectRelative } from "../../../../flown/frontend/ui/chaseCamera";
import { metresPerPixel } from "../../../../flown/frontend/utils/geometry";
import {
  mercatorX,
  mercatorY,
} from "../../../../flown/frontend/utils/mercator";
import { createMapLibreMock } from "../../testHelpers";
import { resetMapLibreMock } from "../../../mocks/maplibre-gl";

const WIDTH = 1000;
const HEIGHT = 700;
const ZOOM = 10;
const PITCH = 60;
const BEARING = 30;
const CENTRE = { lng: 8, lat: 50 };

type MockMap = ReturnType<typeof createMapLibreMock>;

describe("ribbonsNear", () => {
  afterEach(() => resetMapLibreMock());

  function view(): MockMap {
    const map = createMapLibreMock();
    const container = map.getContainer();
    Object.defineProperty(container, "clientWidth", { value: WIDTH });
    Object.defineProperty(container, "clientHeight", { value: HEIGHT });
    map.jumpTo({
      center: [CENTRE.lng, CENTRE.lat],
      zoom: ZOOM,
      pitch: PITCH,
      bearing: BEARING,
    });
    return map;
  }

  /** The relief under every place, and under the middle of the map */
  function onRelief(
    map: MockMap,
    metres: (lng: number) => number,
    middle: number,
  ): void {
    map.getTerrain.mockReturnValue({ source: "terrain" });
    map.queryTerrainElevation.mockImplementation((at) =>
      metres((at as [number, number])[0]),
    );
    map.getCenterElevation.mockReturnValue(middle);
  }

  /** Where a place `metres` above the middle of the map is drawn */
  function drawn(lng: number, lat: number, metres: number): Point {
    const world = 512 * 2 ** ZOOM;
    const metresPerPx =
      metresPerPixel(ZOOM) * Math.cos((CENTRE.lat * Math.PI) / 180);
    const focal = HEIGHT / 2 / Math.tan((36.87 * Math.PI) / 360);
    const { x, y } = projectRelative(
      (mercatorX(lng) - mercatorX(CENTRE.lng)) * world,
      (mercatorY(CENTRE.lat) - mercatorY(lat)) * world,
      metres / metresPerPx,
      BEARING,
      PITCH,
      focal,
    );
    return { x: WIDTH / 2 + x, y: HEIGHT / 2 + y } as Point;
  }

  /** A ribbon 0.02 degrees east from `lng`, 0.002 degrees wide */
  function ribbon(
    lng: number,
    lat: number,
    [base, height]: [number, number],
  ): MapGeoJSONFeature {
    const [west, east] = [lng, lng + 0.02];
    const [south, north] = [lat - 0.001, lat + 0.001];
    return {
      type: "Feature",
      properties: {},
      layer: {
        paint: {
          "fill-extrusion-base": base,
          "fill-extrusion-height": height,
        },
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [west, north],
            [east, north],
            [east, south],
            [west, south],
            [west, north],
          ],
        ],
      },
    } as unknown as MapGeoJSONFeature;
  }

  const near = (map: MockMap, feature: MapGeoJSONFeature, point: Point) =>
    ribbonsNear(map as unknown as MapLibreMap)(feature, point, CENTRE.lng);

  // Near the lower and the upper edge of the map, where the scale of its
  // middle is off by a third and more
  const PLACES = [
    [8, 50],
    [7.85, 49.86],
    [8.2, 50.3],
  ] as const;

  it("is on a ribbon where the map draws it in the air, all over a tilted map", () => {
    const map = view();
    for (const [lng, lat] of PLACES) {
      const feature = ribbon(lng, lat, [3000, 3200]);
      const on = near(map, feature, drawn(lng + 0.015, lat, 3200))!;

      expect(on.distance).toBe(0);
      // Over the ground three quarters along, not the ground at the pointer
      expect(Math.abs(on.at[0] - lng - 0.015)).toBeLessThan(0.001);
      expect(on.at[1]).toBeCloseTo(lat, 2);
      // Not on the ground it stands over
      expect(
        near(map, feature, drawn(lng + 0.015, lat, 0))!.distance,
      ).toBeGreaterThan(20);
    }
  });

  it("stands on the relief under the ribbon, higher or lower than the middle of the map", () => {
    const map = view();
    onRelief(map, (lng) => 1000 + (lng - 8) * 4000, 1000);
    for (const [lng, lat] of PLACES) {
      const feature = ribbon(lng, lat, [3000, 3200]);
      const rise = (lng + 0.01 - 8) * 4000;

      expect(
        near(map, feature, drawn(lng + 0.01, lat, rise + 3200))!.distance,
      ).toBe(0);
    }
  });

  it("measures the pixels to one beside it, its wall as well as its top", () => {
    const map = view();
    const feature = ribbon(8, 50, [1000, 3000]);
    const top = drawn(8.02, 50, 3000);

    expect(near(map, feature, drawn(8.01, 50, 2000))!.distance).toBe(0);
    const beside = { x: top.x + 30, y: top.y } as Point;
    const { distance } = near(map, feature, beside)!;
    expect(distance).toBeGreaterThan(15);
    expect(distance).toBeLessThan(31);
  });

  it("tells which of two in line is in front", () => {
    const map = view();
    // The view looks up at 30 degrees from north: ahead is further away
    const front = near(map, ribbon(7.99, 49.95, [0, 100]), drawn(8, 49.95, 0))!;
    const behind = near(map, ribbon(7.99, 50.1, [0, 100]), drawn(8, 50.1, 0))!;

    expect(front.distance).toBe(0);
    expect(behind.distance).toBe(0);
    expect(front.depth).toBeLessThan(behind.depth);
  });

  it("follows the padding of the map, and the world the pointer is in", () => {
    const map = view();
    map.getPadding.mockReturnValue({ top: 0, right: 0, bottom: 0, left: 200 });
    const point = drawn(8.01, 50, 3200);
    const moved = { x: point.x + 100, y: point.y } as Point;

    expect(near(map, ribbon(8, 50, [3000, 3200]), moved)!.distance).toBe(0);
    expect(near(map, ribbon(368, 50, [3000, 3200]), moved)!.distance).toBe(0);
  });

  it("curves with the globe, which near its middle is the flat map", () => {
    const map = view();
    map.getProjection.mockReturnValue({ type: "globe" });
    const [lng, lat] = [8.03, 50.02];

    expect(
      near(map, ribbon(lng, lat, [3000, 3600]), drawn(lng + 0.01, lat, 3300))!
        .distance,
    ).toBeLessThan(1);
    // Half round the world: beyond the rim, far from where it is drawn flat
    expect(
      near(map, ribbon(80, 0, [3000, 3600]), drawn(80, 0, 3300))!.distance,
    ).toBeGreaterThan(1000);
  });

  it("finds nothing of a ribbon behind the camera, nor in what is no ribbon", () => {
    const map = view();
    const point = { x: 500, y: 350 } as Point;

    expect(near(map, ribbon(7, 48, [3000, 3200]), point)).toBeNull();
    const line = {
      layer: {},
      geometry: { type: "LineString", coordinates: [[8, 50]] },
    } as unknown as MapGeoJSONFeature;
    expect(near(map, line, point)).toBeNull();
  });
});

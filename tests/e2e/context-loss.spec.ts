/**
 * The switches of the map pressed while it has lost its WebGL context: a
 * phone or a busy GPU takes it away for a moment, the page stays, and the
 * map has no style until it has it back. MapLibre itself is what the unit
 * tests cannot stand in for here: it starts an empty style for a source or a
 * layer added meanwhile and keeps that one, which left the map without a
 * flight. The page errors every spec watches for cover the rest.
 */
import {
  BASE_STYLE_LABELS,
  test,
  expect,
  holdBaseStyle,
  type Page,
} from "./fixtures";
import { gotoApp, waitForPathData } from "./helpers";
import { getOrientation } from "./map";

/**
 * How long the map may take to have everything back. It is well under a
 * second, but four to five with the trace that CI records and a map drawn
 * in software, right at the default limit.
 */
const RESTORED = { timeout: 20_000 };

/** Take the WebGL context of the map away; returns what gives it back */
async function loseContext(page: Page): Promise<() => Promise<void>> {
  const context = await page.evaluateHandle(() => {
    const canvas = window.mapApp!.map!.getCanvas();
    const lose = (
      canvas.getContext("webgl2") as WebGL2RenderingContext
    ).getExtension("WEBGL_lose_context")!;
    const lost = new Promise((resolve) => {
      canvas.addEventListener("webglcontextlost", resolve, { once: true });
    });
    lose.loseContext();
    return lost.then(() => lose);
  });
  return () => context.evaluate((lose) => lose.restoreContext());
}

/** The layers of the map, none while it has no style */
function layers(page: Page): Promise<string[]> {
  return page.evaluate(() => window.mapApp!.map!.getLayersOrder());
}

test.describe("a lost WebGL context", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await waitForPathData(page);
  });

  test("gives the flights back with Satellite and the 3D view turned on meanwhile", async ({
    page,
  }) => {
    const before = await layers(page);
    const restore = await loseContext(page);
    expect(await layers(page)).toEqual([]);

    await page.locator("#satellite-btn").click();
    await page.locator("#three-d-btn").click();
    // Their code has arrived, and has nothing to set itself up on yet
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.terrainActive))
      .toBe(true);
    expect(await layers(page)).toEqual([]);
    await restore();

    await expect
      .poll(() => layers(page), RESTORED)
      .toEqual(
        expect.arrayContaining([...before, "satellite", "terrain-hillshade"]),
      );
    const lifted = await page.evaluate(() => {
      const map = window.mapApp!.map!;
      return {
        terrain: map.getTerrain() !== null,
        ribbons:
          map.getPaintProperty("paths-altitude-3d", "fill-extrusion-height") !==
          undefined,
      };
    });
    expect(lifted).toEqual({ terrain: true, ribbons: true });
  });

  test("steps the heatmap back for the Altitude switched on meanwhile", async ({
    page,
  }) => {
    const opacity = () =>
      page.evaluate(() => {
        const map = window.mapApp!.map!;
        return map.getLayer("heat")
          ? JSON.stringify(map.getPaintProperty("heat", "heatmap-opacity"))
          : null;
      });
    const altitude = page.locator("#altitude-btn");
    const full = await opacity();
    await altitude.click();
    await expect.poll(opacity).not.toBe(full);
    const dimmed = await opacity();
    await altitude.click();
    await expect.poll(opacity).toBe(full);

    const restore = await loseContext(page);
    await altitude.click();
    await restore();

    await expect.poll(opacity, RESTORED).toBe(dimmed);
  });

  test("turns to the globe chosen meanwhile", async ({ page }) => {
    const restore = await loseContext(page);
    await page.locator("#globe-btn").click();
    await restore();

    await expect
      .poll(async () => (await layers(page)).length, RESTORED)
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await getOrientation(page)).projection, RESTORED)
      .toBe("globe");
  });
});

test("a base style that arrives while the WebGL context is lost keeps the flights", async ({
  page,
}) => {
  const release = await holdBaseStyle(page);
  await gotoApp(page);
  await waitForPathData(page);
  const before = await layers(page);
  const restore = await loseContext(page);

  const answered = page.waitForResponse(/style\.json/);
  release();
  await (await answered).finished();
  // For the page to take the answer in as well
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(await layers(page)).toEqual([]);
  await restore();

  // It took the place of the style the map was to restore, and every flight
  // was gone until a reload
  await expect
    .poll(() => layers(page), RESTORED)
    .toEqual(expect.arrayContaining([...before, BASE_STYLE_LABELS]));
});

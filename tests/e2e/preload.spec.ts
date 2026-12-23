/**
 * The data the page opens on is asked for early, and fetched once.
 *
 * The page asks for the two index files and the year it opens on before
 * MapLibre and the bundle have run. The loader then has to take those
 * responses instead of downloading the largest file of the page a second
 * time: the year's from the window, where yearPreload.ts leaves it, and the
 * index files' from their preloads, which only match its fetch() when the two
 * agree on the URL and on the request mode (the `crossorigin` on the link).
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { waitForPathData } from "./helpers";
import { attributionControl } from "./map";

/** The data files the page asks for from here on */
function dataRequests(page: Page): string[] {
  const requested: string[] = [];
  page.on("request", (request) => {
    const file = request.url().split("/data/")[1];
    if (file?.endsWith(".json")) requested.push(file);
  });
  return requested;
}

/** The files a page opened at `path` asks for while the app does not run */
async function requestedWithoutApp(
  page: Page,
  path: string,
): Promise<string[]> {
  const context = page.context();
  const other = await context.newPage();
  await other.route("**/shared.bundle.js*", (route) => route.abort());
  const requested = dataRequests(other);
  await other.goto(path);
  await other.close();
  return requested.sort();
}

test("the first data files are preloaded and fetched once", async ({
  page,
}) => {
  const requested = dataRequests(page);

  await page.goto("/index.html");
  await waitForPathData(page);

  const latest = await page.evaluate(() =>
    Math.max(...window.mapApp!.siteData.metadata!.available_years),
  );
  const preloaded = await page
    .locator('link[rel="preload"][as="fetch"]:not([href^="https:"])')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(preloaded).toEqual(["data/metadata.json", "data/airports.json"]);
  expect(requested.sort()).toEqual(
    [`${latest}/data.json`, "airports.json", "metadata.json"].sort(),
  );
});

/** The years the site has flights of */
async function siteYears(page: Page): Promise<number[]> {
  const metadata = await page.request.get("/data/metadata.json");
  return ((await metadata.json()) as { available_years: number[] })
    .available_years;
}

/** The files of the years, with the two index files */
function filesOf(years: number[]): string[] {
  return [
    ...years.map((year) => `${year}/data.json`),
    "airports.json",
    "metadata.json",
  ].sort();
}

test("another year is asked for in place of the latest", async ({ page }) => {
  const years = await siteYears(page);
  const other = Math.min(...years);
  expect(other).toBeLessThan(Math.max(...years));
  const requested = dataRequests(page);

  // Whether a link names it, or the last visit had it
  for (const path of [`/index.html?y=${other}`, "/index.html"]) {
    requested.length = 0;
    await page.goto(path);
    await waitForPathData(page);
    expect(await page.evaluate(() => window.mapApp!.selectedYear)).toBe(
      String(other),
    );
    expect(requested.sort(), path).toEqual(filesOf([other]));
    // Asked for by the page, and not only by the app
    expect(await requestedWithoutApp(page, path), path).toEqual(
      filesOf([other]),
    );
  }
});

test("a link to all years asks for each of them once", async ({ page }) => {
  const years = await siteYears(page);
  const requested = dataRequests(page);

  await page.goto("/index.html?y=all");
  await waitForPathData(page);

  expect(requested.sort()).toEqual(filesOf(years));
  expect(await requestedWithoutApp(page, "/index.html?y=all")).toEqual(
    filesOf(years),
  );
});

test("CARTO's style is preloaded as the page asks for it @keys", async ({
  page,
}) => {
  const styles: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/dark-matter-gl-style/style.json")) {
      styles.push(request.url());
    }
  });

  await page.goto("/index.html");
  await waitForPathData(page);
  // The base style has arrived and gone under the flights
  await expect(attributionControl(page)).toContainText("CARTO");

  // With the site's key, or without one when it has none (baseStyle.ts)
  const key = await page.evaluate(() => window.MAP_CONFIG!.cartoApiKey);
  const query = key ? `?key=${encodeURIComponent(key)}` : "";
  const preloaded = await page
    .locator('link[rel="preload"][as="fetch"][href^="https:"]')
    .evaluateAll((links) =>
      links.map((link) => [
        link.getAttribute("href"),
        link.getAttribute("crossorigin"),
      ]),
    );
  expect(preloaded).toEqual([
    [
      `https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json${query}`,
      "",
    ],
  ]);
  // The app's fetch took the preload rather than asking again
  expect(styles).toEqual([preloaded[0]![0]]);
});

test("the modules the app imports are preloaded", async ({ page }) => {
  await page.goto("/index.html");

  // The chunk the bundle shares with the lazy ones, and the map library:
  // both are needed before anything draws, and neither is discovered until
  // the bundle has been parsed, and the year worker's file, which is imported
  // only once those have run. Not MapLibre's worker, which would hold them up.
  const preloaded = await page
    .locator('link[rel="modulepreload"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(preloaded).toEqual([
    "./mapApp.bundle.js",
    "./shared.bundle.js",
    "./vendor/maplibre-gl.mjs",
    "./yearWorker.bundle.js",
  ]);
});

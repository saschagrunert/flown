/**
 * The start of the page when not everything arrives: what it says while its
 * code is on the way, when that never comes and from a file, and the flights
 * it shows without the index files.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { test, expect, type Page } from "./fixtures";
import { gotoApp, toastMessage, waitForAppReady } from "./helpers";
import { SITES } from "./sites";

const loading = "#loading";
const serveHint = "#serve-hint";
const stallHint = "#stall-hint";

test("says that it is loading before its code has come", async ({ page }) => {
  let deliver = (): void => {};
  const held = new Promise<void>((done) => (deliver = done));
  await page.route("**/shared.bundle.js", async (route) => {
    await held;
    await route.continue();
  });

  // On a slow line the page was an empty map with dead controls, and after
  // ten seconds said that it had been opened as a file
  await page.goto("/index.html", { waitUntil: "commit" });
  await expect(page.locator(loading)).toBeVisible();
  await expect(page.locator(loading)).toContainText("Loading");

  deliver();
  await waitForAppReady(page);
  await expect(page.locator(loading)).toBeHidden();
  await expect(page.locator(serveHint)).toBeHidden();
});

test("offers a reload when its code does not come", async ({ page }) => {
  await page.route("**/vendor/maplibre-gl.mjs", (route) => route.abort());

  await page.goto("/index.html", { waitUntil: "commit" });

  const notice = page.getByRole("alert").filter({ hasText: "Reload" });
  await expect(notice).toContainText("The map could not be loaded");
  await expect(page.locator(loading)).toBeHidden();
  await expect(page.locator(serveHint)).toBeHidden();
  await expect(page.locator("#wrapped-btn")).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  await page.unroute("**/vendor/maplibre-gl.mjs");
  await notice.getByRole("button", { name: "Reload" }).click();
  await waitForAppReady(page);
});

test("offers a reload when its configuration does not come", async ({
  page,
}) => {
  // The module loads and does nothing without it, and no error says so
  await page.route("**/map_config.js", (route) => route.abort());

  await page.goto("/index.html", { waitUntil: "commit" });

  const notice = page.getByRole("alert").filter({ hasText: "Reload" });
  await expect(notice).toContainText("The map could not be loaded");
  await expect(notice).toHaveCount(1);
  await expect(page.locator(loading)).toBeHidden();
});

test("knows the start view of flights around the world for what it is", async ({
  page,
}) => {
  // The map shows less than the bounds ask for where the world does not fill
  // the window, and names a centre beyond 180 degrees from the other side
  await page.setViewportSize({ width: 820, height: 1180 });
  for (const bounds of [
    [
      [40.6, -73.8],
      [52.4, 13.5],
    ],
    [
      [-34, -118],
      [53, 151],
    ],
    [
      [-17.75, 177.44],
      [-13.63, 187.94],
    ],
  ]) {
    await page.route("**/map_config.js", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /"bounds":\[\[.*?\]\]/,
        `"bounds":${JSON.stringify(bounds)}`,
      );
      await route.fulfill({ response, body });
    });
    await gotoApp(page);
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isReset()))
      .toBe(true);
    await page.unroute("**/map_config.js");
  }
});

test("offers a reload by its stylesheet alone when no script comes", async ({
  page,
}) => {
  // The connection drops behind the page and its stylesheet, and start.js,
  // which would say so, is among what does not come
  await page.route(/\.m?js$/, (route) => route.abort());
  await page.goto("/index.html?y=all");

  const hint = page.locator(stallHint);
  await expect(page.locator(loading)).toBeVisible();
  // Half a minute late: on a slow line the code may still be coming
  await expect(hint).toHaveCSS("display", "block");
  await expect(hint).toBeHidden();
  await hint.evaluate((el) => {
    for (const wait of el.getAnimations()) wait.finish();
  });
  await expect(hint).toBeVisible();

  await page.unroute(/\.m?js$/);
  await hint.getByRole("link", { name: "Reload the page" }).click();
  await waitForAppReady(page);
  // The page it was, and the hint is gone for good
  await expect(page.locator("#year-select")).toHaveValue("all");
  await expect(hint).toHaveCSS("display", "none");
});

/**
 * A page of a context of its own, which the fixtures do not watch: they
 * take a file for a third party's, and need JavaScript. It reaches no other
 * host either.
 */
async function ownPage(
  browser: Browser,
  options?: BrowserContextOptions,
): Promise<Page> {
  const context = await browser.newContext(options);
  await context.route("https://**", (route) => route.abort());
  return context.newPage();
}

for (const [what, file, change] of [
  ["cannot be parsed", "shared.bundle.js", () => "const = 1;"],
  [
    "throws",
    "shared.bundle.js",
    // Ahead of the code, which would have started the app by its end
    (code: string) => `throw new Error("no");\n${code}`,
  ],
  [
    "is of another release",
    "vendor/maplibre-gl.mjs",
    () => "export const older = 1;",
  ],
] as const) {
  test(`offers a reload when its code ${what}`, async ({
    browser,
    baseURL,
  }) => {
    // Not the page of the fixture, which fails a test on such an error
    const page = await ownPage(browser);
    await page.route(`**/${file}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: change(await response.text()) });
    });
    await page.goto(`${baseURL}/index.html`);

    // The script element says nothing then, and the page was loading forever
    const notice = page.getByRole("alert").filter({ hasText: "Reload" });
    await expect(notice).toContainText("The map could not start");
    await expect(page.locator(loading)).toBeHidden();
    await expect(page.locator(stallHint)).toHaveCSS("display", "none");
    await expect(page.locator("#wrapped-btn")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.context().close();
  });
}

test("does not take a wait for Your flights for code that did not run", async ({
  page,
}) => {
  // LOCAL_FLIGHTS_KEY of state/localFlags.ts, which asks for a location
  await page.addInitScript(() =>
    localStorage.setItem("flown-local-flights", "1"),
  );
  let deliver = (): void => {};
  const held = new Promise<void>((done) => (deliver = done));
  await page.route("**/local.bundle.js*", async (route) => {
    await held;
    await route.continue();
  });

  // The app is made once their bundle has come, long after the module ran
  await page.goto("/index.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator(loading)).toBeVisible();
  await expect(page.locator(".init-error")).toHaveCount(0);

  deliver();
  await waitForAppReady(page);
  await expect(page.locator(".init-error")).toHaveCount(0);
});

test("says how to serve it when it is opened as a file", async ({
  browser,
  site,
}) => {
  const page = await ownPage(browser);
  const index = resolve(SITES[site].dir, "index.html");
  await page.goto(pathToFileURL(index).href);

  await expect(page.locator(serveHint)).toBeVisible();
  await expect(page.locator(serveHint)).toContainText("python3 -m http.server");
  await expect(page.locator(loading)).toBeHidden();
  await page.context().close();
});

test("shows no loading without JavaScript", async ({ browser, baseURL }) => {
  const page = await ownPage(browser, { javaScriptEnabled: false });
  await page.goto(`${baseURL}/index.html`);

  const message = page.locator(".noscript-message");
  await expect(message).toBeVisible();
  // The map covered it, which counts as visible all the same
  expect(
    await message.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === el;
    }),
  ).toBe(true);
  // It appears a moment late, so its display says more than what shows
  await expect(page.locator(loading)).toHaveCSS("display", "none");
  await page.context().close();
});

test("shows the year it ships with without the list of years", async ({
  page,
}) => {
  let served = false;
  await page.route("**/data/metadata.json", (route) =>
    served ? route.continue() : route.abort(),
  );
  await gotoApp(page);
  const year = await page
    .locator("#year-select option[selected]")
    .first()
    .getAttribute("value");

  // The map stayed empty over a year that had loaded
  await expect
    .poll(() => page.evaluate(() => window.mapApp?.currentData !== null))
    .toBe(true);
  expect(await page.evaluate(() => window.mapApp!.selectedYear)).toBe(year);
  const toast = toastMessage(page, "The list of years is unavailable");
  await expect(toast).toBeVisible();

  served = true;
  await toast.getByRole("button", { name: "Retry" }).click();
  await expect
    .poll(() => page.locator("#year-select option").count())
    .toBeGreaterThan(2);
  await expect(page.locator("#year-select")).toHaveValue(year!);
  await expect(toast).toHaveCount(0);
});

test("shows the flights while the airports are on their way", async ({
  page,
}) => {
  let deliver = (): void => {};
  const held = new Promise<void>((done) => (deliver = done));
  await page.route("**/data/airports.json", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/index.html");

  await expect
    .poll(() => page.evaluate(() => window.mapApp?.currentData?.path_info))
    .toBeTruthy();
  await expect(page.locator(".airport-marker-root")).toHaveCount(0);
  // Nor does the loading indicator stand over them, saying they are loading
  await expect(page.locator("#loading")).toBeHidden();

  deliver();
  await expect(page.locator(".airport-marker-root").first()).toBeVisible();
});

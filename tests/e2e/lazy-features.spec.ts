/**
 * Replay, Wrapped and the statistics panel are fetched only when they are
 * used.
 *
 * They are a large part of the frontend and most visits open none of them,
 * so replay and Wrapped are each built into a bundle of its own, and its
 * styles into a stylesheet of its own, that the page imports on demand; the
 * statistics panel rides in the Wrapped bundle. The saving is only real if a
 * first visit fetches none of them, and a feature only works if both of its
 * files arrive when it is opened, so both halves are checked here. Opening
 * Wrapped says nothing about replay, so it must not fetch replay's files
 * either: not under the reduced motion the suite runs with, where Wrapped
 * plays no intro over the heat cloud of the feature bundle.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { test, expect } from "./fixtures";
import {
  gotoApp,
  knownYears,
  openWrapped,
  toastMessage,
  toggleStatsPanel,
  usesMobileBar,
  waitForAppReady,
  waitForPathData,
  waitForStatsContent,
} from "./helpers";
import { mapPopup, openAirportPopup } from "./map";
import { PHONE_LAYOUT_QUERY } from "../../flown/frontend/utils/device";
import type { Page } from "./fixtures";
import { SITES } from "./sites";

const FEATURES = "features.bundle.js";
const FEATURES_CSS = "features.css";
const WRAPPED = "wrapped.bundle.js";
const WRAPPED_CSS = "wrapped.css";
/**
 * The packing of share tokens, the export and the popup's list of flights,
 * which every page fetches once it has a moment (initMapApp), after its
 * first visit
 */
const EXTRAS = "extras.bundle.js";
/** The phone's bar and sheet, which only the phone layout fetches */
const PHONE = "phone.bundle.js";
const PHONE_CSS = "phone.css";

/** The types a browser is strict about */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
};

/** The requests the page made so far for a bundle, retries included */
function trackBundleRequests(page: Page, name: string): string[] {
  const requested: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(`/${name}`)) requested.push(request.url());
  });
  return requested;
}

/** Keep a bundle from arriving until what is returned is called */
async function holdBundle(page: Page, name: string): Promise<() => void> {
  let deliver = (): void => {};
  const held = new Promise<void>((resolve) => (deliver = resolve));
  await page.route(`**/${name}*`, async (route) => {
    await held;
    await route.continue();
  });
  return () => deliver();
}

/** The requests the page made so far for a stylesheet */
function trackCssRequests(page: Page, name: string): string[] {
  const requested: string[] = [];
  page.on("request", (request) => {
    // A bundle's source map may carry the name as well, so match the end
    // of the path, which the build it belongs to follows as a query
    // (versioned in services/lazyImport.ts)
    if (new URL(request.url()).pathname.endsWith(`/${name}`)) {
      requested.push(request.url());
    }
  });
  return requested;
}

test.describe("the lazy bundles", () => {
  test("are not fetched by a visit that opens neither feature", async ({
    page,
  }) => {
    const requested = [
      ...[FEATURES, WRAPPED].map((name) => trackBundleRequests(page, name)),
      ...[FEATURES_CSS, WRAPPED_CSS].map((name) =>
        trackCssRequests(page, name),
      ),
    ];

    await gotoApp(page);
    await waitForAppReady(page);
    // Exercise the parts of the map that stay in the main bundle
    await page.locator("#heatmap-btn").click();
    await page.locator("#airports-btn").click();

    expect(requested.flat()).toEqual([]);
    // ... and the replay control still says whether replay is possible,
    // which is what the main bundle has to answer on its own
    await expect(page.locator("#replay-btn")).toHaveAttribute(
      "title",
      "Pick flights with timing data to replay, under Flights in the statistics",
    );
  });

  test("leave the phone's bar to the phone layout", async ({ page }) => {
    const requested = [
      trackBundleRequests(page, PHONE),
      trackCssRequests(page, PHONE_CSS),
    ];
    const extras = trackBundleRequests(page, EXTRAS);
    await gotoApp(page);
    // The page has had its moment once the extras have come
    await expect.poll(() => extras.length).toBeGreaterThan(0);

    const phone = await page.evaluate(
      (query) => matchMedia(query).matches,
      PHONE_LAYOUT_QUERY,
    );
    expect(requested.map((urls) => urls.length > 0)).toEqual([phone, phone]);
  });

  test("open Wrapped pressed after Replay all, whose code comes first", async ({
    page,
  }) => {
    const deliverFeatures = await holdBundle(page, FEATURES);
    const deliverWrapped = await holdBundle(page, WRAPPED);
    await gotoApp(page);
    await waitForAppReady(page);

    await page.locator("#replay-all-btn").click();
    await page.locator("#wrapped-btn").click();
    deliverFeatures();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.mapApp!.pendingToggles.has("toggleReplayAll"),
        ),
      )
      .toBe(false);
    expect(await page.evaluate(() => window.mapApp!.replayActive)).toBe(false);

    deliverWrapped();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.wrappedVisible))
      .toBe(true);
  });

  test("bring Wrapped when it is opened, only once and without replay", async ({
    page,
  }) => {
    const requested = trackBundleRequests(page, WRAPPED);
    const features = trackBundleRequests(page, FEATURES);
    const featuresCss = trackCssRequests(page, FEATURES_CSS);
    await gotoApp(page);
    await waitForAppReady(page);

    const dialog = await openWrapped(page);
    await expect(dialog).toBeVisible();

    expect(requested).toHaveLength(1);

    // Closing and reopening must not fetch it again
    await dialog.locator(".close-btn").click();
    await expect(dialog).toBeHidden();
    await expect(await openWrapped(page)).toBeVisible();

    expect(requested).toHaveLength(1);
    expect(features).toEqual([]);
    expect(featuresCss).toEqual([]);
  });

  test("share one copy of the modules with the main bundle", async ({
    page,
  }) => {
    const shared: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/shared.bundle.js")) {
        shared.push(request.url());
      }
    });
    await gotoApp(page);
    await waitForAppReady(page);
    await openWrapped(page);

    // The DOM cache is a singleton the app invalidates; a second copy inside
    // a lazy bundle would quietly hold stale elements. A module is
    // instantiated once per URL, so each lazy bundle importing the chunk
    // the app already loaded is what gives them all the same instance.
    for (const name of [FEATURES, WRAPPED, PHONE, EXTRAS]) {
      const bundle = await page.request.get(new URL(name, page.url()).href);
      expect(await bundle.text()).toContain('"./shared.bundle.js"');
    }
    expect(shared).toHaveLength(1);
  });

  test("load Wrapped on the next try after a failed one", async ({ page }) => {
    const requested = trackBundleRequests(page, WRAPPED);
    await gotoApp(page);
    await waitForAppReady(page);
    // A network blip, or a deploy replacing the file, on the first request
    let failed = false;
    await page.route(`**/${WRAPPED}*`, (route) => {
      if (failed) return route.continue();
      failed = true;
      return route.abort();
    });

    const mobile = await usesMobileBar(page);
    await page.locator(mobile ? "#mobile-tab-wrapped" : "#wrapped-btn").click();
    await expect(
      toastMessage(page, "its code could not be loaded"),
    ).toBeVisible();

    // A browser may keep the failure of that URL for the life of the page;
    // the retry must reach the server anyway
    await expect(await openWrapped(page)).toBeVisible();
    expect(requested).toHaveLength(2);
    expect(requested[1]).not.toBe(requested[0]);
  });

  test("show on the control that its code is on its way @desktop", async ({
    page,
  }) => {
    await gotoApp(page);
    await waitForAppReady(page);
    let deliver = (): void => {};
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route(`**/${WRAPPED}*`, async (route) => {
      await held;
      await route.continue();
    });

    // The button looked dead for as long as the bundle took
    await page.locator("#wrapped-btn").click();
    await expect(page.locator("#wrapped-btn")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(page.locator("#toast-status")).toHaveText("Loading Wrapped…");

    deliver();
    await expect(page.locator("#wrapped-modal")).toBeVisible();
    await expect(page.locator("[aria-busy]")).toHaveCount(0);
  });

  test("start no mode over the search opened while its code came @desktop", async ({
    page,
  }) => {
    const deliver = await holdBundle(page, FEATURES);
    await gotoApp(page);
    await waitForAppReady(page);

    await page.locator("#replay-all-btn").click();
    await page.locator("#search-btn").click();
    // Too short to ask for places, which would leave the site
    await page.locator("#location-search-input").pressSequentially("Le");
    // Marked after a moment: its end says nothing before that
    await expect(page.locator("#replay-all-btn")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    deliver();
    await expect(page.locator("[aria-busy]")).toHaveCount(0);

    // The replay closed it over the words being typed, and its Pause took
    // the keys
    const replaying = () => page.evaluate(() => window.mapApp!.replayState.all);
    expect(await replaying()).toBe(false);
    await expect(page.locator("#location-search-input")).toBeFocused();
    await page.keyboard.press("Escape");
    await page.locator("#replay-all-btn").click();
    await expect.poll(replaying).toBe(true);
  });

  test("play the year picked while the code of Replay all came @desktop", async ({
    page,
  }) => {
    const deliver = await holdBundle(page, FEATURES);
    await gotoApp(page);
    await waitForPathData(page);
    const year = (await knownYears(page)).at(-2)!;
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(`**/${year}/**`, async (route) => {
      await held;
      await route.continue();
    });

    await page.locator("#replay-all-btn").click();
    const asked = page.waitForRequest(`**/${year}/**`);
    await page.locator("#year-select").selectOption(year);
    await asked;
    // The replay came first, put the dropdown back and played the old year
    deliver();
    await expect(page.locator("#replay-all-btn")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    answer();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.replayState.all))
      .toBe(true);
    expect(await page.evaluate(() => window.mapApp!.selectedYear)).toBe(year);
    await expect(page.locator("#year-select")).toHaveValue(year);
  });

  test("start Replay all beside the statistics opened while its code came @desktop", async ({
    page,
  }) => {
    const deliver = await holdBundle(page, FEATURES);
    await gotoApp(page);
    await waitForAppReady(page);

    await page.locator("#replay-all-btn").click();
    await page.locator("#stats-btn").click();
    await expect(page.locator("#stats-rail")).toBeVisible();
    deliver();

    await expect(page.locator("#replay-all-controls")).toBeVisible();
    await expect(page.locator("#stats-rail")).toBeVisible();
  });

  test("bring Wrapped over the cross-section of a link that opens meanwhile @desktop", async ({
    page,
  }) => {
    let deliver = (): void => {};
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route(`**/${WRAPPED}*`, async (route) => {
      await held;
      await route.continue();
    });
    let open = (): void => {};
    const later = new Promise<void>((resolve) => (open = resolve));
    await page.route(`**/${FEATURES}*`, async (route) => {
      await later;
      await route.continue();
    });
    await gotoApp(page, "/?x=51.55,11.9,51.6,12.3");
    await waitForAppReady(page);

    await page.locator("#wrapped-btn").click();
    open();
    await expect(page.locator("#cross-section-btn")).toHaveClass(/\bactive\b/);
    deliver();
    await expect(page.locator("#wrapped-modal")).toBeVisible();
  });

  test("bring Wrapped over the search pressed before it @desktop", async ({
    page,
  }) => {
    let deliver = (): void => {};
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route(`**/${WRAPPED}*`, async (route) => {
      await held;
      await route.continue();
    });
    let open = (): void => {};
    const later = new Promise<void>((resolve) => (open = resolve));
    await page.route("**/search.bundle.js*", async (route) => {
      await later;
      await route.continue();
    });
    await gotoApp(page);
    await waitForAppReady(page);

    // The search opens while Wrapped's code comes, which was taken for the
    // press after Wrapped's: nothing opened, and nothing said why
    await page.locator("#search-btn").click();
    await page.locator("#wrapped-btn").click();
    open();
    await expect(page.locator("#search-btn")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    deliver();
    await expect(page.locator("#wrapped-modal")).toBeVisible();
  });

  test("offer the reload when a deploy left one that cannot run @desktop", async ({
    page,
  }) => {
    await gotoApp(page);
    await waitForAppReady(page);
    // The host has another build by now, whose bundles name the exports of
    // the page's shared.bundle.js by letters that stand for others there
    await page.route("**/mapApp.bundle.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: '/* flown build 000000000000 */\nimport"./shared.bundle.js";',
      }),
    );
    let requests = 0;
    await page.route(`**/${FEATURES}*`, (route) => {
      requests++;
      return route.fulfill({
        contentType: "text/javascript",
        body: "undefined.map();",
      });
    });

    await page.locator("#replay-all-btn").click();
    // The same message again replaces the one that fades out
    await expect(toastMessage(page, "The site was updated")).toHaveCount(1);
    await expect(
      toastMessage(page, "its code could not be loaded"),
    ).toHaveCount(0);

    // Known from then on, without another try
    await page.locator("#replay-all-btn").click();
    await expect(toastMessage(page, "The site was updated")).toHaveCount(1);
    expect(requests).toBe(1);
  });

  // The switches ask for the bundle on their own, and said to check the
  // connection beside it
  for (const id of ["three-d-btn", "satellite-btn"]) {
    test(`offer that reload alone for #${id} @desktop`, async ({ page }) => {
      await gotoApp(page);
      await waitForAppReady(page);
      await page.route(`**/${FEATURES}*`, (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'export const BUILD = "000000000000";',
        }),
      );

      for (let press = 0; press < 2; press++) {
        await page.locator(`#${id}`).click();
        await expect(toastMessage(page, "The site was updated")).toHaveCount(1);
        await expect(page.locator(`#${id}`)).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await expect(page.locator(".toast-error")).toHaveCount(0);
      }
    });
  }

  test("run the new build after that reload, whatever the browser's cache holds @desktop", async ({
    browser,
  }) => {
    // GitHub Pages lets the browser keep every file for ten minutes. A
    // server and a context of its own: a route of Playwright's, which every
    // other spec has, switches the browser's cache off. Third parties are
    // out of reach through a proxy that is not there.
    let deployed = false;
    const server = createServer((request, response) => {
      const name = request.url!.split("?", 1)[0]!.slice(1) || "index.html";
      const path = join(SITES.docs.dir, name);
      if (!existsSync(path)) {
        response.writeHead(404).end();
        return;
      }
      let body = readFileSync(path);
      if (deployed && name === "mapApp.bundle.js") {
        body = Buffer.from(
          String(body).replace(/^.*?\*\//, "/* flown build 000000000000 */"),
        );
      } else if (deployed && name === "shared.bundle.js") {
        body = Buffer.concat([body, Buffer.from("\nwindow.isNewBuild=true;")]);
      } else if (deployed && name === FEATURES) {
        body = Buffer.from("undefined.map();");
      }
      const headers = {
        "Cache-Control": "max-age=600",
        "Content-Type": CONTENT_TYPES[extname(name)] ?? "text/plain",
        ETag: `"${createHash("sha256").update(body).digest("hex")}"`,
      };
      if (request.headers["if-none-match"] === headers.ETag) {
        response.writeHead(304, headers).end();
      } else response.writeHead(200, headers).end(body);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const context = await browser.newContext({
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
    });
    try {
      const page = await context.newPage();
      await gotoApp(page, `http://127.0.0.1:${port}/`);
      await waitForAppReady(page);
      const isNewBuild = () => page.evaluate(() => "isNewBuild" in window);
      expect(await isNewBuild()).toBe(false);

      deployed = true;
      await page.locator("#replay-all-btn").click();
      const reloaded = page.waitForEvent("load");
      await toastMessage(page, "The site was updated")
        .getByRole("button", { name: "Reload" })
        // The first message fades out as the loader's caller says it again
        .last()
        .click();
      await reloaded;

      await expect.poll(isNewBuild).toBe(true);
    } finally {
      await context.close();
      server.closeAllConnections();
      server.close();
    }
  });

  test("bring Wrapped's stylesheet, and neither panel shows before", async ({
    page,
  }) => {
    const css = trackCssRequests(page, WRAPPED_CSS);
    await gotoApp(page);
    await waitForAppReady(page);

    // Both panels are in the markup from the first paint. Their layout is in
    // features.css and wrapped.css, so styles.css has to hide them on its
    // own until those land
    await expect(page.locator("#replay-controls")).toBeHidden();
    await expect(page.locator("#wrapped-modal")).toBeHidden();
    expect(css).toEqual([]);

    const dialog = await openWrapped(page);
    await expect(dialog).toBeVisible();

    expect(css).toHaveLength(1);
    // Applied, not merely fetched: this display only exists in wrapped.css
    const styled = await page
      .locator("#wrapped-container")
      .evaluate((el) => getComputedStyle(el).display);
    expect(styled).toBe("flex");
  });

  test("bring the statistics panel with the Wrapped bundle, once", async ({
    page,
  }) => {
    const requested = trackBundleRequests(page, WRAPPED);
    const css = trackCssRequests(page, WRAPPED_CSS);
    const features = trackBundleRequests(page, FEATURES);
    await gotoApp(page);
    await waitForAppReady(page);

    await toggleStatsPanel(page);
    const panel = page.locator("#stats-panel");
    await expect(panel).toContainText("Flights");
    // Styled, not merely filled: the lead figures' grid is in wrapped.css
    const lead = await panel
      .locator(".stats-lead")
      .evaluate((el) => getComputedStyle(el).display);
    expect(lead).toBe("grid");
    expect(requested).toHaveLength(1);
    expect(css).toHaveLength(1);

    // Closing and opening again, and Wrapped after it, fetch nothing more
    await toggleStatsPanel(page);
    await toggleStatsPanel(page);
    await expect(await openWrapped(page)).toBeVisible();
    expect(requested).toHaveLength(1);
    expect(css).toHaveLength(1);
    expect(features).toEqual([]);
  });

  test("close the statistics after a failed load, and load them on the next try", async ({
    page,
  }) => {
    await gotoApp(page);
    await waitForAppReady(page);
    let failed = false;
    await page.route(`**/${WRAPPED}*`, (route) => {
      if (failed) return route.continue();
      failed = true;
      return route.abort();
    });

    const mobile = await usesMobileBar(page);
    await page.locator(mobile ? "#mobile-tab-stats" : "#stats-btn").click();
    await expect(
      toastMessage(page, "their code could not be loaded"),
    ).toBeVisible();
    await expect(page.locator("#stats-rail")).toBeHidden();

    await page.locator(mobile ? "#mobile-tab-stats" : "#stats-btn").click();
    await expect(await waitForStatsContent(page)).toContainText("Flights");
  });

  test("list an airport's flights without fetching either bundle", async ({
    page,
  }) => {
    const requested = [FEATURES, WRAPPED].map((name) =>
      trackBundleRequests(page, name),
    );
    const css = [FEATURES_CSS, WRAPPED_CSS].map((name) =>
      trackCssRequests(page, name),
    );
    await gotoApp(page);
    await waitForPathData(page);
    const airport = await page.evaluate(
      () =>
        Object.entries(window.mapApp!.airportToPaths).sort(
          (a, b) => b[1].size - a[1].size,
        )[0]![0],
    );

    await openAirportPopup(page, airport);

    // The list used to be part of the feature bundle, which the first
    // popup fetched with its stylesheet
    await expect(mapPopup(page).locator(".popup-flight").first()).toBeVisible();
    expect(requested.flat()).toEqual([]);
    expect(css.flat()).toEqual([]);
  });
});

import { test, expect, type Locator, type Page } from "./fixtures";
import {
  activateReplay,
  attachErrorCollectors,
  expectNoA11yViolations,
  expectNoA11yViolationsCrowded,
  gotoApp,
  openWrapped,
  relevantConsoleErrors,
  toggleStatsPanel,
  usesMobileBar,
  waitForPathData,
} from "./helpers";
import {
  airportMarkerCenter,
  airportMarkerIsFocused,
  attributionControl,
  centerOnAirport,
  focusAirportMarker,
  getZoom,
  mapMarkers,
  mapPopup,
  mapSurface,
  waitForMapReady,
  watchPopupRemovals,
  zoomControl,
} from "./map";
import { DOUBLE_TAP_MS } from "../../flown/frontend/utils/mapHelpers";

/**
 * Two airports with flights, as far apart as the data allows, so that the
 * popup of one never covers the marker of the other
 */
async function twoAirports(page: Page): Promise<[string, string]> {
  await page.waitForFunction(
    () => Object.keys(window.mapApp?.airportToPaths ?? {}).length > 1,
  );
  return page.evaluate(() => {
    const app = window.mapApp!;
    const names = Object.keys(app.airportToPaths).filter(
      (name) => app.airportMarkers[name],
    );
    const at = (name: string) => app.airportMarkers[name]!.getLatLng();
    const first = names[0]!;
    const distance = (name: string) =>
      Math.hypot(at(name).lat - at(first).lat, at(name).lng - at(first).lng);
    const far = names.reduce((a, b) => (distance(b) > distance(a) ? b : a));
    return [first, far];
  });
}

/**
 * Past the double tap time of the page (DOUBLE_TAP_MS in
 * utils/mapHelpers.ts), which is longer than the one of Chrome (300 ms)
 * and Safari, with a margin for the page's clock against the test's
 */
const PAST_DOUBLE_TAP_MS = DOUBLE_TAP_MS + 100;

/**
 * Two taps on an airport's marker that the browser counts as a double tap.
 * Chromium is handed both at once with the times they happen at, so the gap
 * between them is the one given and not how long the page took over the
 * first; that made it a single tap now and then. No other engine takes a
 * pair, which is why the spec that needs one runs in Chromium alone.
 */
async function doubleTap(page: Page, name: string): Promise<void> {
  const { x, y } = await airportMarkerCenter(page, name);
  const cdp = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  const steps = [
    ["touchStart", 0],
    ["touchEnd", 0.05],
    ["touchStart", 0.15],
    ["touchEnd", 0.2],
  ] as const;
  for (const [type, at] of steps) {
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchStart" ? [{ x, y }] : [],
      timestamp: start + at,
    });
  }
  await cdp.detach();
}

/** An airport's marker, a button named after the airport */
function airportMarker(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

// Outside the describe below, whose beforeEach loads the page: the
// collectors have to be in place before the only load. Loading the page a
// second time made WebKit report the tile requests the first page left
// open as failed ("Map error: AJAXError: Load failed") while it unloaded.
test("page loads without errors or CSP violations", async ({ page }) => {
  const errors = await attachErrorCollectors(page);

  await gotoApp(page);

  expect(errors.cspViolations).toEqual([]);
  expect(relevantConsoleErrors(errors)).toEqual([]);
});

// Outside the describe below as well: the year has to fail on the first load
test("the panel of a first load without flights has no WCAG A/AA violations", async ({
  page,
}) => {
  await page.route("**/data/*/data.json", (route) => route.abort());

  await gotoApp(page);

  await expect(page.locator("#map-empty")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry loading the flights" }),
  ).toBeVisible();
  await expectNoA11yViolations(page, "map without flights");
});

// Outside the describe below as well: the request has to be held on the first
// load. Here for the webkit project too: WebKit asked for the file a second
// time when it was still arriving as the app wanted it.
test("downloads the year once though the app runs before it is in", async ({
  page,
}) => {
  let requests = 0;
  let release = (): void => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/data/*/data.json", async (route) => {
    requests++;
    await released;
    await route.fallback();
  });

  await page.goto("/index.html");
  // The app has started and waits for the year
  await expect(page.locator("#loading")).toContainText(/Loading \d{4} flights/);
  release();
  await waitForPathData(page);

  expect(requests).toBe(1);
});

test.describe("Core", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  // One load for each of these two rather than one for every fact, with soft
  // expectations, so that a failure still names each that is wrong. This one
  // is the same in every engine and layout
  test("what a fresh page is given @desktop", async ({ page }) => {
    await test.step("content security policy", async () => {
      const csp = await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute("content");
      expect.soft(csp).toContain("default-src 'self'");
      // Scripts and styles come from the site itself; the map tiles are the
      // only third party the page is allowed to reach
      expect.soft(csp).toContain("script-src 'self';");
      expect.soft(csp).toContain("style-src 'self';");
      expect.soft(csp).not.toContain("file:");
      expect.soft(csp).not.toContain("unsafe-inline");
      expect.soft(csp).not.toContain("unpkg.com");
      expect.soft(csp).not.toContain("jsdelivr");
      expect.soft(csp).toContain("base-uri 'none'");
      // Every sink takes only what a policy made (utils/trustedHtml.ts), so
      // the specs fail on a sink the policies do not cover
      expect.soft(csp).toContain("require-trusted-types-for 'script'");
      expect.soft(csp).toContain("trusted-types flown default");
    });

    await test.step("title", async () => {
      await expect.soft(page).toHaveTitle("Flown");
    });

    await test.step("map config", async () => {
      const config = await page.evaluate(() => window.MAP_CONFIG);
      expect.soft(config).toBeTruthy();
      expect.soft(config!.bounds).toHaveLength(2);
      expect.soft(config!.dataDir).toBe("data");
    });

    await test.step("metadata", async () => {
      const metadata = await page.evaluate(
        () => window.mapApp?.siteData.metadata,
      );
      expect.soft(metadata).toBeTruthy();
      // The statistics are computed in the browser, not exported
      expect.soft(metadata).not.toHaveProperty("stats");
      expect.soft(metadata!.aircraft_models).toEqual(expect.any(Object));
      expect.soft(metadata!.aircraft_models).not.toBeNull();
      const years = metadata!.available_years;
      expect.soft(years.length).toBeGreaterThan(0);
      expect.soft(years).toEqual([...years].sort((a, b) => a - b));
      for (const year of years) {
        expect.soft(Number.isInteger(year)).toBe(true);
        expect.soft(year).toBeGreaterThanOrEqual(1990);
        expect.soft(year).toBeLessThanOrEqual(new Date().getFullYear() + 1);
      }
    });

    await test.step("airports", async () => {
      const airports = await page.evaluate(
        () => window.mapApp?.siteData.airports,
      );
      expect.soft(Array.isArray(airports)).toBe(true);
      expect.soft(airports!.length).toBeGreaterThan(0);
    });
  });

  // And this one is not
  test("what a fresh page shows", async ({ page }) => {
    await test.step("the map library takes over the map container", async () => {
      const mapContainer = page.locator("#map");
      await expect.soft(mapContainer).toBeVisible();
      await waitForMapReady(page);
    });

    await test.step("the map has a surface to draw on", async () => {
      await expect.soft(mapSurface(page)).toBeAttached();
    });

    await test.step("airport markers are rendered on the map", async () => {
      const markers = mapMarkers(page);
      await expect.soft(markers.first()).toBeAttached({ timeout: 15000 });
      expect.soft(await markers.count()).toBeGreaterThan(0);
    });

    await test.step("the attribution is shown", async () => {
      const attribution = attributionControl(page);
      await expect.soft(attribution).toBeVisible();
      await expect.soft(attribution).toContainText("OpenStreetMap");
    });

    await test.step("the zoom control is gone", async () => {
      // Pinch, scroll and double tap cover zooming
      await expect.soft(zoomControl(page)).toHaveCount(0);
    });

    await test.step("the loading indicator is a status region and hidden", async () => {
      const loading = page.locator("#loading");
      await expect.soft(loading).toBeHidden();
      // The label is the status; the progress bar next to it is not part of
      // the live region, which would announce every step of its value
      const status = loading.locator('[role="status"]');
      await expect.soft(status.locator("#loading-text")).toBeAttached();
      await expect.soft(status.locator("#loading-progress")).toHaveCount(0);
      await expect.soft(loading.locator("#loading-progress")).toBeAttached();
    });

    await test.step("the heatmap is on", async () => {
      const btn = page.locator("#heatmap-btn");
      await expect.soft(btn).toHaveAttribute("aria-pressed", "true");
      await expect.soft(btn).toHaveCSS("opacity", "1");
    });

    await test.step("the replay controls are hidden", async () => {
      await expect.soft(page.locator("#replay-controls")).toBeHidden();
    });

    await test.step("icon-only buttons have matching title and aria-label", async () => {
      for (const selector of [
        "#stats-collapse-btn",
        "#replay-play-btn",
        "#replay-pause-btn",
        "#replay-stop-btn",
      ]) {
        const button = page.locator(selector);
        const title = await button.getAttribute("title");
        expect.soft(title, selector).toBeTruthy();
        await expect.soft(button).toHaveAttribute("aria-label", title!);
      }
      // Unavailable, Share mode and Replay keep their name and say why in the
      // title, which a screen reader reads as the description
      for (const [selector, name] of [
        [
          "#isolate-btn",
          "Share mode: show only the selected flights and lock the selection",
        ],
        ["#replay-btn", "Replay selected flights"],
      ]) {
        const button = page.locator(selector!);
        await expect.soft(button).toHaveAttribute("aria-disabled", "true");
        await expect.soft(button).toHaveAttribute("aria-label", name!);
        await expect.soft(button).not.toHaveAttribute("title", name!);
        await expect
          .soft(button)
          .toHaveAccessibleDescription((await button.getAttribute("title"))!);
      }
    });

    await test.step("the controls come before the map's markers in the tab order", async () => {
      // The markers are dozens of tab stops; the skip link goes past the
      // controls to them, and the controls are not behind them
      await expect
        .soft(page.locator(".skip-nav"))
        .toHaveAttribute("href", "#map");
      const before = await page.evaluate(() => {
        const map = document.getElementById("map")!;
        const precedes = (id: string): boolean | null => {
          const element = document.getElementById(id);
          if (!element) return null;
          return !!(
            element.compareDocumentPosition(map) &
            Node.DOCUMENT_POSITION_FOLLOWING
          );
        };
        return ["left-buttons", "right-buttons", "mobile-bar"].map(precedes);
      });
      expect.soft(before.slice(0, 2)).toEqual([true, true]);
      // The phone's bar, where there is one
      expect.soft(before[2]).not.toBe(false);
    });
  });

  test("control buttons are present @desktop", async ({ page, isMobile }) => {
    test.skip(
      isMobile,
      "The bottom bar replaces the columns; see mobile.spec.ts",
    );
    const buttons = [
      "#heatmap-btn",
      "#altitude-btn",
      "#airspeed-btn",
      "#airports-btn",
      "#stats-btn",
      "#export-btn",
      "#share-btn",
      "#wrapped-btn",
      "#replay-btn",
      "#isolate-btn",
    ];

    for (const selector of buttons) {
      await expect(page.locator(selector)).toBeVisible();
    }

    // Above the breakpoint the columns are the interface; the bar must not
    // also be up, offering the same controls twice
    await expect(page.locator("#mobile-bar")).toHaveCount(0);
  });

  test("every labelled control is named by its label (WCAG 2.5.3) @desktop", async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "The columns are hidden below the breakpoint");
    // Speech input users say what they see: "click Airports" found nothing
    // in "Toggle airport markers"
    const controls = await page
      .locator(".control-btn:has(> .control-label)")
      .evaluateAll((buttons) =>
        buttons.map((button) => ({
          label: (
            button.querySelector(".control-label")?.textContent ?? ""
          ).trim(),
          name: button.getAttribute("aria-label") ?? "",
        })),
      );
    expect(controls.length).toBeGreaterThan(5);
    for (const { label, name } of controls) {
      expect(name, label).toMatch(new RegExp(`\\b${label}\\b`, "i"));
    }
  });

  test("replay button is enabled but marked unavailable initially @desktop", async ({
    page,
    isMobile,
  }) => {
    test.skip(
      isMobile,
      "The More sheet carries replay and its hint; see mobile.spec.ts",
    );
    const replayBtn = page.locator("#replay-btn");
    await expect(replayBtn).toBeVisible();
    // The button stays actionable so clicking it can explain why
    expect(
      await replayBtn.evaluate((el) => (el as HTMLButtonElement).disabled),
    ).toBe(false);
    await expect(replayBtn).toHaveAttribute(
      "title",
      "Pick flights with timing data to replay, under Flights in the statistics",
    );
    // Announced as unavailable, but still in the tab order
    await expect(replayBtn).toHaveAttribute("aria-disabled", "true");
    await expect(replayBtn).toHaveAttribute("aria-pressed", "false");
  });

  test("the focus ring of a row on a group's corner is not clipped @desktop", async ({
    page,
    isMobile,
  }) => {
    // A group clips its children to its own radius, so a row sitting against
    // one of its ends needs the matching radius or the ring drawn around it
    // runs into the rounded corner and comes back square.
    test.skip(isMobile, "the columns are replaced by the bar below 768px");

    const corners = await page.evaluate(() =>
      [...document.querySelectorAll(".control-group")].map((group) => {
        // The row that is *shown* last, not the one written last: reading
        // a hidden row would let the radius look present while the row on
        // the corner had none
        const shown = [...group.querySelectorAll(":scope > .control-row")]
          .filter((row) => row.checkVisibility())
          .map((row) => {
            const style = getComputedStyle(row);
            return {
              id: row.querySelector("button, .filter-dropdown")?.id ?? "?",
              bottomLeft: style.borderBottomLeftRadius,
              bottomRight: style.borderBottomRightRadius,
            };
          });
        return shown.at(-1) ?? null;
      }),
    );

    const measured = corners.filter((corner) => corner !== null);
    expect(measured.length).toBeGreaterThan(0);
    for (const corner of measured) {
      expect(corner.bottomLeft, corner.id).not.toBe("0px");
      expect(corner.bottomRight, corner.id).not.toBe("0px");
    }
  });

  test("a country group carries the flag the site published", async ({
    page,
  }) => {
    await toggleStatsPanel(page);
    const group = page.locator(".stats-group").first();
    await expect(group).toBeVisible();

    // The site publishes an SVG per country it visited, so the mark is the
    // same on every platform, Windows included
    const flag = group.locator("img.stats-group-flag");
    await expect(flag).toHaveAttribute("src", /^flags\/[a-z]{2}\.svg$/);
    const src = await flag.getAttribute("src");
    const response = await page.request.get(new URL(src!, page.url()).href);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain("<svg");
  });

  test("github footer is visible and labelled on desktop @desktop", async ({
    page,
  }) => {
    test.skip(
      await usesMobileBar(page),
      "The More sheet carries the GitHub link; see mobile.spec.ts",
    );
    const footer = page.locator("#github-footer");
    await expect(footer).toBeVisible();

    const link = footer.locator("a");
    await expect(link).toHaveAttribute(
      "href",
      "https://github.com/saschagrunert/flown",
    );
    // The project's code, not the pilot's: on a fork's site the link still
    // goes upstream
    await expect(link).toHaveAttribute(
      "aria-label",
      "Flown source code on GitHub",
    );
    // The whole box is the target, not only the icon in its middle
    const [box, target] = await Promise.all([
      footer.boundingBox(),
      link.boundingBox(),
    ]);
    expect(target!.width).toBeGreaterThanOrEqual(box!.width - 2);
    expect(target!.height).toBeGreaterThanOrEqual(box!.height - 2);
  });

  test.describe("Airport popup", () => {
    /**
     * A tap on a touch screen, a click everywhere else. A tap or a click
     * that follows another within the double tap time is the second of a
     * double tap or a double click, which the marker ignores on purpose (see
     * the spec for it), so each waits that time out. It is a clock the test
     * has to get past; nothing on the page could be waited on instead.
     */
    async function activate(
      page: Page,
      marker: Locator,
      hasTouch: boolean,
    ): Promise<void> {
      await page.waitForTimeout(PAST_DOUBLE_TAP_MS);
      await (hasTouch ? marker.tap() : marker.click());
    }

    test("a second activation of a marker closes its popup", async ({
      page,
      hasTouch,
    }) => {
      const [name] = await twoAirports(page);
      await centerOnAirport(page, name, 10);
      const marker = airportMarker(page, name);
      await expect(marker).toHaveAttribute("aria-expanded", "false");

      await activate(page, marker, hasTouch);
      await expect(mapPopup(page)).toContainText(name);
      await expect(marker).toHaveAttribute("aria-expanded", "true");

      await activate(page, marker, hasTouch);
      await expect(mapPopup(page)).toHaveCount(0);
      await expect(marker).toHaveAttribute("aria-expanded", "false");
    });

    test("an open popup has no WCAG A/AA violations", async ({
      page,
      hasTouch,
    }) => {
      const [name] = await twoAirports(page);
      await centerOnAirport(page, name, 10);
      await activate(page, airportMarker(page, name), hasTouch);
      await expect(mapPopup(page)).toContainText(name);

      // Without target-size: a marker next to the popup's airport can
      // shrink below 24 px for as long as the popup is open (a known
      // trade-off of placing the codes); the scan of the initial page,
      // without a popup, checks the markers for it
      await expectNoA11yViolations(page, "airport popup", (builder) =>
        builder.disableRules(["target-size"]),
      );
    });

    test("another airport takes the open popup over without closing it", async ({
      page,
      hasTouch,
    }) => {
      const [first, second] = await twoAirports(page);
      await centerOnAirport(page, first, 10);
      await activate(page, airportMarker(page, first), hasTouch);
      await expect(mapPopup(page)).toContainText(first);
      const removals = await watchPopupRemovals(page);

      await centerOnAirport(page, second, 10);
      await activate(page, airportMarker(page, second), hasTouch);

      await expect(mapPopup(page)).toContainText(second);
      expect(await removals()).toBe(0);
      await expect(airportMarker(page, first)).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(airportMarker(page, second)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });

    test("a double click or double tap leaves the popup open", async ({
      page,
      hasTouch,
      browserName,
    }) => {
      // WebKit takes one tap at a time, handing the next over only once the
      // page has done with the last, and the popup of the first tap keeps it
      // busy for half a second in CI: the feature bundle is fetched, the
      // flights are listed, and the map is panned until the popup shows in
      // full, which carries the marker out from under a second tap. The two
      // reached the page 640 ms apart there, farther than the app takes as
      // one double tap, however they were sent. The double tap itself is
      // covered by the mobile project, which Chromium hands the pair at
      // once, and the `detail` of 1 WebKit reports for every tap by the
      // tests of createActivationFilter.
      test.skip(
        browserName === "webkit",
        "WebKit cannot be handed two taps within a double tap",
      );
      const [name] = await twoAirports(page);
      await centerOnAirport(page, name, 10);
      const marker = airportMarker(page, name);

      if (hasTouch) {
        await doubleTap(page, name);
      } else {
        await marker.dblclick();
      }

      await expect(mapPopup(page)).toContainText(name);
      await expect(marker).toHaveAttribute("aria-expanded", "true");
      // Nor does it zoom the map
      expect(await getZoom(page)).toBe(10);
    });

    test("Enter on the marker closes its popup, and focus stays there", async ({
      page,
    }) => {
      const [name] = await twoAirports(page);
      await centerOnAirport(page, name, 10);
      await focusAirportMarker(page, name);
      await page.keyboard.press("Enter");
      await expect(mapPopup(page)).toContainText(name);

      // Opened from the keyboard, the popup took focus; back to the marker
      await focusAirportMarker(page, name);
      await page.keyboard.press("Enter");

      await expect(mapPopup(page)).toHaveCount(0);
      expect(await airportMarkerIsFocused(page, name)).toBe(true);
      await expect(airportMarker(page, name)).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    });
  });

  test.describe("Accessibility", () => {
    test("initial page has no WCAG A/AA violations", async ({ page }) => {
      await expectNoA11yViolations(page, "initial page");
    });

    test("open stats panel has no WCAG A/AA violations", async ({ page }) => {
      // Waits for the figures, so the check covers them rather than the
      // loading line of the first opening
      await toggleStatsPanel(page);
      await expect(page.locator("#stats-panel")).toBeVisible();

      await expectNoA11yViolations(page, "stats panel");
    });

    test("replay controls have no WCAG A/AA violations", async ({ page }) => {
      await activateReplay(page);

      await expectNoA11yViolationsCrowded(page, "replay controls");
    });

    test("wrapped dialog has no WCAG A/AA violations", async ({ page }) => {
      await openWrapped(page);
      await expect(page.locator("#wrapped-card-airports")).toBeVisible();

      await expectNoA11yViolations(page, "wrapped dialog");
    });
  });
});

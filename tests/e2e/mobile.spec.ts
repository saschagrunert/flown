/**
 * Mobile bottom bar and sheet.
 *
 * Below the breakpoint the two control columns are replaced by the bar from
 * ui/mobileBar.ts and the sheet from ui/mobileSheet.ts. These specs drive
 * that interface; the behaviour the columns cover on wider viewports is
 * exercised here through the bar instead.
 */
import {
  test,
  expect,
  holdElevationTiles,
  THREE_D_TIP_KEY,
  type Page,
} from "./fixtures";
import {
  activateReplay,
  attachErrorCollectors,
  chooseSheetOption,
  closeMobileSheet,
  expectNoA11yViolations,
  expectNoA11yViolationsCrowded,
  gotoApp,
  knownYears,
  layerButton,
  layerSwitch,
  openMobileSheet,
  openWrapped,
  playUntilProgress,
  relevantConsoleErrors,
  selectFlightsForReplay,
  selectPathForReplay,
  settleAnimations,
  toggleLayer,
  toggleStatsPanel,
  waitForAircraftFilter,
  waitForAppReady,
  waitForPathData,
  waitForYearFilter,
  type ErrorCollector,
  toastMessage,
} from "./helpers";
import {
  airportsOnMap,
  attributionControl,
  busiestAirport,
  expectAviationTiles,
  getCenter,
  getOrientation,
  getZoom,
  heatmapOnMap,
  mapPopupCloseButton,
  mapPopupContent,
  openAirportPopup,
  setOrientation,
  twistRotate,
  waitForMapReady,
} from "./map";

/** The smallest comfortable touch target on both mobile platforms */
const MIN_TAP_TARGET_PX = 44;

const TABS = [
  { id: "layers", label: "Layers" },
  { id: "filter", label: "Filter" },
  { id: "stats", label: "Stats" },
  { id: "wrapped", label: "Wrapped" },
  { id: "more", label: "More" },
] as const;

/** Every tap target of a locator set is big enough to hit */
async function expectTapTargets(page: Page, selector: string): Promise<void> {
  const targets = page.locator(selector);
  const count = await targets.count();
  expect(count, `no tap targets matched ${selector}`).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    const target = targets.nth(index);
    const box = (await target.boundingBox())!;
    const name = (await target.getAttribute("id")) ?? selector + " " + index;
    expect(box.width, `${name} width`).toBeGreaterThanOrEqual(
      MIN_TAP_TARGET_PX,
    );
    expect(box.height, `${name} height`).toBeGreaterThanOrEqual(
      MIN_TAP_TARGET_PX,
    );
  }
}

/** The tag of a test that loads the page itself, see the beforeEach below */
const OWN_LOAD = "@own-load";

test.describe("Mobile bar", () => {
  test.skip(
    ({ isMobile }) => !isMobile,
    "The bar is only built below the 768px breakpoint",
  );

  // The bar and the sheet are built at runtime and are the only interface
  // this viewport has, so every flow below is also a smoke test for them:
  // error-free.spec.ts drives the columns, which are not here.
  let errors: ErrorCollector;

  // A test tagged OWN_LOAD opens the page itself, with a link of its own.
  // Loading it a second time made WebKit report the tile requests the first
  // page left open as failed while it unloaded, which the checks below
  // counted against the test.
  test.beforeEach(async ({ page }, testInfo) => {
    errors = await attachErrorCollectors(page);
    if (!testInfo.tags.includes(OWN_LOAD)) await gotoApp(page);
  });

  test.afterEach(() => {
    // Not after a test that failed already: in WebKit the screenshot
    // Playwright takes of it adds a <style> the CSP refuses (see
    // relevantConsoleErrors in helpers.ts), which only repeated the failure
    // as a CSP violation of its own
    const info = test.info();
    if (info.status !== info.expectedStatus) return;
    expect(errors.cspViolations).toEqual([]);
    expect(relevantConsoleErrors(errors)).toEqual([]);
  });

  test("the map shortcuts open search and statistics", async ({ page }) => {
    await page.locator("#phone-brand").tap();
    await expect(page.locator("#location-search-input")).toBeVisible();
    await page.locator(".location-search-close").tap();
    const summary = page.locator("#phone-summary");
    await expect(summary).toContainText("flights");
    // The figures alone would not say what the button does
    await expect(summary).toHaveAccessibleName(/^Statistics, Flight time \d/);
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await summary.tap();
    await expect(page.locator("#stats-rail")).toBeVisible();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect(summary).toBeHidden();
  });

  test(
    "the summary names the aircraft filtered by, and keeps its text inside",
    { tag: OWN_LOAD },
    async ({ page }) => {
      const response = await page.request.get("data/metadata.json");
      const metadata = (await response.json()) as {
        aircraft_models: Record<string, string>;
      };
      const [aircraft] = Object.keys(metadata.aircraft_models);
      await gotoApp(page, `/?y=all&a=${aircraft}`);
      const summary = page.locator("#phone-summary");
      await expect(summary).toContainText(`${aircraft}: `);
      await expect(summary).toHaveAccessibleName(
        new RegExp(`^Statistics, Flight time, all years · ${aircraft} `),
      );
      await page.setViewportSize({ width: 320, height: 640 });
      const beyond = () =>
        summary.evaluate((pill) => {
          const text = pill.querySelector(".overview-counts")!;
          const { right, top, height } = pill.getBoundingClientRect();
          const beside = document.elementFromPoint(right + 2, top + height / 2);
          return {
            text: text.getBoundingClientRect().right > right,
            shown: pill.contains(beside),
          };
        });
      await expect.poll(beyond).toEqual({ text: false, shown: false });
      // One of the visitor's own flights can have a longer name, whose text
      // takes a second line
      await summary
        .locator(".overview-counts")
        .evaluate((text) => text.prepend("Motor glider "));
      expect(await beyond()).toEqual({ text: false, shown: false });
    },
  );

  test("the summary totals a selection above its profile, and the chip takes the top", async ({
    page,
  }) => {
    await selectPathForReplay(page);
    const summary = page.locator("#phone-summary");
    const profile = page.locator("#flight-profile");
    await expect(profile).toBeVisible();
    await expect(summary).toContainText("1 flight ·");
    await expect(page.locator("#phone-brand")).toBeHidden();
    // A toast hides the summary, which would have no box to compare
    await expect(summary).toBeVisible();
    await expect
      .poll(async () => {
        const above = (await summary.boundingBox())!;
        const below = (await profile.boundingBox())!;
        return above.y + above.height <= below.y;
      })
      .toBe(true);
  });

  test("the first flight picked is framed clear of the summary and the chip", async ({
    page,
  }) => {
    await waitForPathData(page);
    const start = await getZoom(page);
    // The tallest of the small flights: the height decides its framing, and
    // the start view shows it too small to leave it as it is
    const pathId = await page.evaluate(() => {
      const app = window.mapApp!;
      const flights = new Map<number, [number[], number[]]>();
      for (const { path_id, coords, time } of app.currentData!.path_segments) {
        if (time === undefined || time === null) continue;
        const [lats, lngs] = flights.get(path_id) ?? [[], []];
        for (const [lat, lng] of coords) {
          lats.push(lat);
          lngs.push(lng);
        }
        flights.set(path_id, [lats, lngs]);
      }
      const span = (values: number[]): number =>
        Math.max(...values) - Math.min(...values);
      const [tallest] = [...flights]
        .map(([id, [lats, lngs]]) => ({
          id,
          height: span(lats),
          ratio: span(lats) / span(lngs),
        }))
        .filter(({ height }) => height > 0.1 && height < 0.8)
        .sort((a, b) => b.ratio - a.ratio);
      app.pathSelection.selectFlight(tallest!.id);
      return tallest!.id;
    });
    await expect.poll(() => getZoom(page)).toBeGreaterThan(start + 0.5);
    await waitForMapReady(page);
    // The summary moves up as the profile opens, which the framing was
    // measured too early for: the flight ended behind them
    await expect
      .poll(() =>
        page.evaluate((id) => {
          const map = window.mapApp!.map!;
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          const top = map.getContainer().getBoundingClientRect().top;
          const ys = window
            .mapApp!.currentData!.path_segments.filter((s) => s.path_id === id)
            .flatMap((s) =>
              s.coords.map(([lat, lng]) => map.project([lng, lat]).y + top),
            );
          return (
            Math.min(...ys) >= box("#selection-chip").bottom &&
            Math.max(...ys) <= box("#phone-summary").top
          );
        }, pathId),
      )
      .toBe(true);
  });

  test("the selection's chip leaves the figures of the profile in view at 400% zoom", async ({
    page,
  }) => {
    await selectPathForReplay(page);
    const profile = page.locator("#flight-profile");
    // 1280 x 1024 at 400%, the reflow case of WCAG 1.4.10, and lower still
    for (const [width, height] of [
      [320, 256],
      [360, 225],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(profile).toBeVisible();
      await expect
        .poll(
          async () => {
            const chip = (await page.locator("#selection-chip").boundingBox())!;
            return (await profile.boundingBox())!.y - chip.y - chip.height;
          },
          { message: `${width}x${height}` },
        )
        .toBeGreaterThanOrEqual(0);
    }
  });

  test(
    "the start view keeps every airport clear of the summary",
    { tag: OWN_LOAD },
    async ({ page }) => {
      // An unfolded phone: the height limits the fit there, not the width
      await page.setViewportSize({ width: 673, height: 841 });
      await gotoApp(page);
      const summary = page.locator("#phone-summary");
      await expect(summary).toBeVisible();
      const { y } = (await summary.boundingBox())!;
      const lowest = await page
        .locator(".airport-marker")
        .evaluateAll((dots) =>
          Math.max(...dots.map((dot) => dot.getBoundingClientRect().bottom)),
        );
      expect(lowest).toBeGreaterThan(0);
      expect(lowest).toBeLessThan(y);
    },
  );

  test(
    "the start view is the same with stylesheets that come last",
    { tag: OWN_LOAD },
    async ({ page, browserName }) => {
      test.skip(
        browserName !== "webkit",
        "Chromium runs no module script before the stylesheets are in",
      );
      let deliver = (): void => {};
      const held = new Promise<void>((resolve) => (deliver = resolve));
      await page.route("**/styles.css", async (route) => {
        await held;
        await route.continue();
      });
      // The phone's own, which the app asks for, later still: until it is in
      // as well WebKit applied neither
      await page.route("**/phone.css*", async (route) => {
        await held;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.continue();
      });
      await page.goto("/", { waitUntil: "commit" });
      // The app is at its start, where it fitted the view without the heights
      // of the bar and the summary, which the stylesheet has, before it
      // waited for that. Asked by the clock: no frame is drawn until then.
      await page.waitForFunction(() => "mapApp" in window, undefined, {
        polling: 50,
      });
      deliver();
      await waitForAppReady(page);
      const start = await getCenter(page);

      // Where Reset view goes is fitted with the stylesheets in
      await page.evaluate(async () => {
        const app = window.mapApp!;
        app.map!.jumpTo({ center: [10, 50], zoom: 7 });
        await app.resetView();
      });
      await expect
        .poll(async () => (await getCenter(page)).lat)
        .toBeCloseTo(start.lat, 3);
    },
  );

  test("a page pinched larger can be pinched back on the map", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Sets the page's zoom over CDP");
    const touchAction = (): Promise<string> =>
      page
        .locator(".maplibregl-canvas")
        .evaluate((canvas) => getComputedStyle(canvas).touchAction);
    expect(await touchAction()).toBe("none");

    // As after a pinch on a sheet: with it closed, only the map may be in view
    const cdp = await page.context().newCDPSession(page);
    const zoomPage = (pageScaleFactor: number) =>
      cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor });
    // Two fingers one above the other, which the map takes for a tilt too;
    // whether it kept a move of them from the browser
    const pinch = async (): Promise<boolean> => {
      await page.evaluate(() => {
        document.body.dataset["kept"] = "false";
        addEventListener("touchmove", (event) => {
          if (event.defaultPrevented) document.body.dataset["kept"] = "true";
        });
      });
      for (const [type, apart] of [
        ["touchStart", 90],
        ["touchMove", 70],
        ["touchMove", 50],
        ["touchMove", 30],
        ["touchEnd", 0],
      ] as const) {
        await cdp.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: apart
            ? [
                { x: 200, y: 350 - apart, id: 0 },
                { x: 200, y: 350 + apart, id: 1 },
              ]
            : [],
        });
      }
      return page.evaluate(() => document.body.dataset["kept"] === "true");
    };
    expect(await pinch()).toBe(true);
    await zoomPage(2);
    await expect.poll(touchAction).toBe("auto");
    expect(await pinch()).toBe(false);
    await zoomPage(1);
    await expect.poll(touchAction).toBe("none");
  });

  test("a pinch on the bar does not zoom the page, unless it is zoomed", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Pinches the page over CDP");
    const cdp = await page.context().newCDPSession(page);
    // Two fingers going apart about the middle of an element
    const spread = async (target: string): Promise<void> => {
      const box = (await page.locator(target).boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      for (const apart of [10, 20, 40, 60, 80, 0]) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: apart === 10 ? "touchStart" : apart ? "touchMove" : "touchEnd",
          touchPoints: apart
            ? [
                { x: x - apart, y, id: 0 },
                { x: x + apart, y, id: 1 },
              ]
            : [],
        });
      }
    };
    const scale = (): Promise<number> =>
      page.evaluate(() => window.visualViewport!.scale);

    await spread("#mobile-bar");
    await spread("#phone-brand");
    expect(await scale()).toBe(1);
    // The bar is there in a low window too, as of a phone held sideways
    const upright = page.viewportSize()!;
    await page.setViewportSize({ width: 844, height: 390 });
    await spread("#mobile-bar");
    expect(await scale()).toBe(1);
    await page.setViewportSize(upright);

    // A sheet is there to be read, and the bar takes the page back. That it
    // zooms shows that the fingers above would have as well.
    await openMobileSheet(page, "layers");
    await spread("#mobile-sheet");
    await expect.poll(scale).toBeGreaterThan(1.2);
    await expect(page.locator("body")).toHaveClass(/page-zoomed/);
    await expect
      .poll(() =>
        page
          .locator("#mobile-bar")
          .evaluate((bar) => getComputedStyle(bar).touchAction),
      )
      .toBe("auto");
  });

  test("a line is drawn after the page was pinched larger and back", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Sets the page's zoom over CDP");
    await page.evaluate(() => window.mapApp!.toggleCrossSection());
    await expect(page.locator("#cross-section .section-hint")).toBeVisible();

    const cdp = await page.context().newCDPSession(page);
    for (const [pageScaleFactor, zoomed] of [
      [2, true],
      [1, false],
    ] as const) {
      await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor });
      await expect
        .poll(() =>
          page.evaluate(() => document.body.classList.contains("page-zoomed")),
        )
        .toBe(zoomed);
    }

    // The drag draws the line rather than pan the map under it
    const center = () =>
      page.evaluate(() => window.mapApp!.map!.getCenter().toArray());
    const before = await center();
    for (const [type, x] of [
      ["touchStart", 100],
      ["touchMove", 150],
      ["touchMove", 200],
      ["touchMove", 300],
      ["touchEnd", 0],
    ] as const) {
      await cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x ? [{ x, y: 300 }] : [],
      });
    }
    await expect(page.locator("#cross-section .section-plot")).toBeVisible();
    expect(await center()).toEqual(before);
    const drawn = await page.evaluate(() => {
      const map = window.mapApp!.map!;
      const [latA, lonA, latB, lonB] = window
        .mapApp!.crossSectionLine.split(",")
        .map(Number) as [number, number, number, number];
      return map.project([lonB, latB]).x - map.project([lonA, latA]).x;
    });
    expect(Math.abs(drawn - 200)).toBeLessThan(2);
  });

  test("the bar replaces the control columns with five tabs", async ({
    page,
  }) => {
    const bar = page.locator("#mobile-bar");
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("aria-label", "Map controls");

    const tabs = page.locator(".mobile-tab");
    await expect(tabs).toHaveCount(TABS.length);
    // The year the map shows is in the name of Filter and on the totals pill
    const year = await page.evaluate(() => window.mapApp!.selectedYear);
    for (const [index, spec] of TABS.entries()) {
      const tab = tabs.nth(index);
      await expect(tab).toHaveAttribute("id", `mobile-tab-${spec.id}`);
      await expect(tab).toHaveText(spec.label);
      if (spec.id === "filter" && year !== "all") {
        await expect(tab).toHaveAccessibleName(`${spec.label}, ${year}`);
      }
    }

    // The columns the bar stands in for are gone, and out of the tab order
    // with them, so the same controls are not offered twice
    await expect(page.locator("#left-buttons")).toBeHidden();
    await expect(page.locator("#right-buttons")).toBeHidden();
  });

  test("every tab is a large enough tap target", async ({ page }) => {
    await expectTapTargets(page, ".mobile-tab");
  });

  test("tapping a sheet tab again closes the sheet", async ({ page }) => {
    for (const id of ["layers", "filter", "more"] as const) {
      await openMobileSheet(page, id);
      await expect(page.locator("#mobile-sheet")).toBeVisible();

      await page.locator(`#mobile-tab-${id}`).click();
      await expect(page.locator("#mobile-sheet")).toBeHidden();
      await expect(page.locator(`#mobile-tab-${id}`)).not.toHaveClass(
        /\bactive\b/,
      );
    }
  });

  test("a sheet stands in its place at once, without a slide", async ({
    page,
  }) => {
    for (const id of ["layers", "more"] as const) {
      const [display, top, gap] = await page.evaluate((id) => {
        const sheet = document.getElementById("mobile-sheet")!;
        const { display } = getComputedStyle(sheet);
        document.getElementById(`mobile-tab-${id}`)!.click();
        const box = sheet.getBoundingClientRect();
        const bar = document.getElementById("mobile-bar")!;
        return [
          display,
          box.top,
          bar.getBoundingClientRect().top - box.bottom,
        ] as const;
      }, id);
      expect(display).toBe("none");
      expect(top).toBeGreaterThan(0);
      expect(Math.abs(gap)).toBeLessThan(2);
      await page.locator(`#mobile-tab-${id}`).click();
      await expect(page.locator("#mobile-sheet")).toBeHidden();
    }
  });

  test(
    "the sheets open beside an extension that takes elements alone (regression)",
    { tag: OWN_LOAD },
    async ({ page }) => {
      // One in Safari on an iPhone wrapped `append` and read the name of
      // every node it was given: the plain strings of the rows with a hint
      // threw, and Layers and More stayed shut
      await page.addInitScript(() => {
        const { prototype } = Element;
        for (const name of ["append", "prepend", "replaceChildren"] as const) {
          const native = prototype[name];
          prototype[name] = function (this: Element, ...nodes) {
            for (const node of nodes) (node as Element).nodeName.toLowerCase();
            native.apply(this, nodes);
          };
        }
      });
      await gotoApp(page);
      for (const id of ["layers", "filter", "more"] as const) {
        await openMobileSheet(page, id);
        await expect(
          page.locator("#mobile-sheet .sheet-row").last(),
        ).toBeVisible();
        await closeMobileSheet(page);
      }
    },
  );

  test("swapping between sheet tabs highlights the new tab", async ({
    page,
  }) => {
    const sheet = page.locator("#mobile-sheet");
    for (const [from, to] of [
      ["filter", "layers"],
      ["layers", "more"],
      ["more", "filter"],
    ] as const) {
      await openMobileSheet(page, from);
      await page.locator(`#mobile-tab-${to}`).click();
      await expect(sheet).toBeVisible();
      await expect(page.locator(`#mobile-tab-${to}`)).toHaveClass(/\bactive\b/);
      await expect(page.locator(`#mobile-tab-${from}`)).not.toHaveClass(
        /\bactive\b/,
      );
      await page.locator(`#mobile-tab-${to}`).click();
      await expect(sheet).toBeHidden();
    }
  });

  test("the tabs that open the sheet say so", async ({ page }) => {
    for (const id of ["layers", "filter", "more"]) {
      const tab = page.locator(`#mobile-tab-${id}`);
      await expect(tab).toHaveAttribute("aria-haspopup", "dialog");
      // Once the sheet is in the page, which a phone fetches the code of
      // as soon as the page has a moment
      await expect(tab).toHaveAttribute("aria-controls", "mobile-sheet");
      // Not a disclosure: the sheet covers the bar and traps focus, so the
      // tab can never be operated while its sheet is open
      await expect(tab).not.toHaveAttribute("aria-expanded", /.*/);
      await expect(tab).not.toHaveClass(/\bactive\b/);
    }
    // Stats is a disclosure of the statistics, as the desktop button is,
    // and Wrapped opens a dialog; neither is a pressed toggle
    const stats = page.locator("#mobile-tab-stats");
    await expect(stats).toHaveAttribute("aria-expanded", "false");
    await expect(stats).toHaveAttribute("aria-controls", "stats-rail");
    await expect(stats).not.toHaveAttribute("aria-pressed", /.*/);
    const wrapped = page.locator("#mobile-tab-wrapped");
    await expect(wrapped).toHaveAttribute("aria-haspopup", "dialog");
    await expect(wrapped).not.toHaveAttribute("aria-pressed", /.*/);
  });

  test.describe("Layers sheet", () => {
    test("opens with a switch for every layer", async ({ page }) => {
      await openMobileSheet(page, "layers");

      const sheet = page.locator("#mobile-sheet");
      await expect(sheet).toHaveAttribute("role", "dialog");
      await expect(sheet).toHaveAttribute("aria-modal", "true");
      await expect(page.locator("#mobile-sheet-title")).toHaveText("Layers");

      for (const layer of ["heatmap", "airports", "altitude", "speed"]) {
        await expect(
          page.locator(`.sheet-row[data-row="${layer}"]`),
        ).toHaveAttribute("role", "switch");
      }

      await expectTapTargets(page, ".sheet-row");
      await expectTapTargets(page, ".mobile-sheet .sheet-close");
    });

    test("a switch toggles the heatmap and the button stays in step", async ({
      page,
    }) => {
      const button = layerButton(page, "heatmap");
      await expect(button).toHaveAttribute("aria-pressed", "true");
      expect(await heatmapOnMap(page)).toBe(true);

      await openMobileSheet(page, "layers");
      const row = layerSwitch(page, "heatmap");
      await expect(row).toHaveAttribute("aria-checked", "true");

      await row.click();

      await expect(row).toHaveAttribute("aria-checked", "false");
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => heatmapOnMap(page)).toBe(false);

      await row.click();

      await expect(row).toHaveAttribute("aria-checked", "true");
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => heatmapOnMap(page)).toBe(true);
    });

    test("a switch toggles the airport markers", async ({ page }) => {
      const button = layerButton(page, "airports");
      await expect(button).toHaveAttribute("aria-pressed", "true");
      expect(await airportsOnMap(page)).toBe(true);

      await openMobileSheet(page, "layers");
      const row = layerSwitch(page, "airports");

      await row.click();

      await expect(row).toHaveAttribute("aria-checked", "false");
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => airportsOnMap(page)).toBe(false);

      await row.click();

      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => airportsOnMap(page)).toBe(true);
    });

    test("the colour layers stay exclusive, with no legend over the map", async ({
      page,
    }) => {
      const legends = page.locator(".color-legend");
      // The heat's included, which a desktop shows with the heatmap on
      await expect(legends).toHaveCount(3);
      for (const legend of await legends.all()) {
        await expect(legend).toBeHidden();
      }

      await openMobileSheet(page, "layers");
      const altitude = layerSwitch(page, "altitude");
      const speed = layerSwitch(page, "airspeed");

      await altitude.click();
      await expect(altitude).toHaveAttribute("aria-checked", "true");
      await expect(layerButton(page, "altitude")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      // The ramp beside the switch stands in for the legend, with its ends
      await expect(altitude.locator(".gradient-chip")).toBeVisible();
      await expect(altitude).toHaveAccessibleName(
        /^Altitude [\d,]+ ft to [\d,]+ ft$/,
      );
      await expect(page.locator("#altitude-legend")).toBeHidden();

      // Only one colour layer at a time
      await speed.click();
      await expect(speed).toHaveAttribute("aria-checked", "true");
      await expect(altitude).toHaveAttribute("aria-checked", "false");
      await expect(altitude).toHaveAccessibleName("Altitude");
      await expect(speed).toContainText(/≤ \d+ kt to ≥ \d+ kt/);
      await expect(layerButton(page, "airspeed")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.locator("#airspeed-legend")).toBeHidden();
    });

    test("the aviation switch toggles the open flightmaps layer", async ({
      page,
    }) => {
      await openMobileSheet(page, "layers");
      const row = layerSwitch(page, "aviation");
      await expect(row).toHaveAttribute("role", "switch");
      await expect(row).toHaveAttribute("aria-checked", "false");
      await expectTapTargets(page, '.sheet-row[data-row="aviation"]');
      // The start view is further out than the charts, which the row says
      await expect(row).toContainText("The charts show once zoomed in");

      await row.click();

      await expect(row).toHaveAttribute("aria-checked", "true");
      await expect(layerButton(page, "aviation")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(await page.evaluate(() => window.mapApp!.aviationVisible)).toBe(
        true,
      );
      await expectAviationTiles(page);
    });
  });

  test.describe("Filter sheet", () => {
    test("changing the year moves the map data with it", async ({ page }) => {
      const years = await knownYears(page);
      const year = years[0]!;
      const source = page.locator("#year-select");

      await openMobileSheet(page, "filter");
      const row = page.locator('.sheet-row[data-row="year"]');
      const select = row.locator("select");

      // The sheet mirrors the page's own dropdown, minus its filter name
      await expect(select.locator("option")).toHaveCount(years.length + 1);
      await expect(select.locator("option").first()).toHaveText("All");
      await expect(select).toHaveValue(await source.inputValue());

      await chooseSheetOption(select, year);

      await waitForYearFilter(page, year);
      await expect(source).toHaveValue(year);
      await expect(row.locator(".sheet-row-value")).toHaveText(year);
    });

    test("shows the year that is on the map when the new one fails to load", async ({
      page,
    }) => {
      const years = await knownYears(page);
      const source = page.locator("#year-select");
      const current = await source.inputValue();
      const other = years.find((year) => year !== current);
      test.skip(other === undefined, "the site has a single year");
      await page.route(`**/data/${other}/data.json`, (route) => route.abort());

      await openMobileSheet(page, "filter");
      const row = page.locator('.sheet-row[data-row="year"]');
      await chooseSheetOption(row.locator("select"), other!);

      const toast = toastMessage(
        page,
        `Could not load the flights of ${other}`,
      );
      await expect(toast).toBeVisible();
      // Above the sheet, not on the rows it is about, whose taps it took
      const sheet = (await page.locator("#mobile-sheet").boundingBox())!;
      const box = (await toast.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(sheet.y);
      // The page put its dropdown back; the row used to keep the failed
      // choice, and picking the current year again changed nothing
      await expect(source).toHaveValue(current);
      await expect(row.locator("select")).toHaveValue(current);
      await expect(row.locator(".sheet-row-value")).toHaveText(current);

      // The failed load is the point of this test; the page logs it, and
      // the browser logs the aborted request
      errors.consoleErrors = errors.consoleErrors.filter(
        (text) =>
          !text.includes(`data/${other}/data.json`) &&
          !text.includes("net::ERR_FAILED"),
      );
    });

    test("changing the aircraft writes back to the page dropdown", async ({
      page,
    }) => {
      const source = page.locator("#aircraft-select");
      const options = source.locator("option");
      const aircraft = (await options.nth(1).getAttribute("value"))!;

      await openMobileSheet(page, "filter");
      const select = page.locator('.sheet-row[data-row="aircraft"] select');
      await expect(select.locator("option")).toHaveCount(await options.count());

      await chooseSheetOption(select, aircraft);

      await waitForAircraftFilter(page, aircraft);
      await expect(source).toHaveValue(aircraft);
    });
  });

  test("the Stats tab opens and closes the statistics panel", async ({
    page,
  }) => {
    const tab = page.locator("#mobile-tab-stats");
    const panel = page.locator("#stats-panel");
    await expect(panel).toBeHidden();

    await tab.click();

    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Flights");
    // A disclosure of the statistics, like the desktop Statistics button
    await expect(tab).toHaveAttribute("aria-expanded", "true");
    // The tab is the way back, so the rail drops its own collapse control
    // The title stays; only the collapse control is redundant on mobile
    await expect(page.locator("#stats-rail-header")).toBeVisible();
    await expect(page.locator("#stats-collapse-btn")).toBeHidden();

    await tab.click();

    await expect(panel).toBeHidden();
    await expect(tab).toHaveAttribute("aria-expanded", "false");

    // So does the close button the other sheets have
    await tab.click();
    await page.getByRole("button", { name: "Close statistics" }).click();
    await expect(panel).toBeHidden();
    await expect(tab).toBeFocused();

    // Escape closes it too, as it closes the other sheets, with the focus
    // from inside it handed to the tab
    await tab.click();
    await expect(panel).toBeVisible();
    await page.locator("#stats-tab").focus();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(tab).toBeFocused();
  });

  test("the statistics sheet stays in its place while it fades out", async ({
    page,
  }) => {
    await toggleStatsPanel(page);
    const rail = page.locator("#stats-rail");
    const open = await rail.boundingBox();
    // The fade of a page with motion, held
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await rail.evaluate((el) => (el.style.transitionDuration = "60s"));

    await page.locator("#mobile-tab-stats").click();

    await expect(rail).toHaveAttribute("hidden");
    await expect(rail).toHaveCSS("display", "flex");
    expect(await rail.boundingBox()).toEqual(open);
  });

  test("the statistics sheet lists the flights on its own Flights tab", async ({
    page,
  }) => {
    await toggleStatsPanel(page);
    const flightsTab = page.locator("#flights-tab");
    const list = page.locator("#flight-list-panel");

    // Inside the sheet, not a sixth tab of the bar
    await expect(page.locator(".mobile-tab")).toHaveCount(TABS.length);
    await flightsTab.click();

    await expect(flightsTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#stats-panel")).toBeHidden();
    const flight = list.locator("tbody .flight-btn").first();
    await expect(flight).toBeVisible();

    // A tap picks one flight at a time, and the sheet over the map it is
    // shown on steps aside
    await flight.click();

    await expect(flight).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#selection-chip-count")).toHaveText(
      /^.+ → .+ selected$/,
    );
    await expect(page.locator("#stats-rail")).toBeHidden();

    // Opened again on the list it was left on
    await page.locator("#mobile-tab-stats").click();
    await expect(flightsTab).toHaveAttribute("aria-selected", "true");
    await page.locator("#stats-tab").click();
    await expect(page.locator("#stats-panel .stats-body")).toBeVisible();
  });

  test("an Escape in the search of the flights leaves the sheet open", async ({
    page,
  }) => {
    await toggleStatsPanel(page);
    await page.locator("#flights-tab").click();
    const search = page.locator(".flights-search");
    await search.fill("ED");

    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();

    // With nothing left to empty, it closed the sheet through the
    // browser's CloseWatcher, a moment after the key
    await search.press("Escape");
    await settleAnimations(page);
    await expect(page.locator("#stats-rail")).toBeVisible();
    await expect(search).toBeFocused();
    await page.locator("#flights-tab").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("#stats-rail")).toBeHidden();
  });

  test("the Wrapped tab opens the year in review", async ({ page }) => {
    const tab = page.locator("#mobile-tab-wrapped");
    const modal = page.locator("#wrapped-modal");
    await expect(modal).toBeHidden();

    await tab.click();

    await expect(modal).toBeVisible();
    await expect(page.locator("#wrapped-card-airports")).toBeVisible();
    await expect(tab).toHaveClass(/\bactive\b/);

    await page.locator("[data-action=closeWrapped]").click();

    await expect(modal).toBeHidden();
    await expect(tab).not.toHaveClass(/\bactive\b/);
  });

  test("a sheet opened while Wrapped's code comes stays open", async ({
    page,
  }) => {
    let deliver = (): void => {};
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/wrapped.bundle.js*", async (route) => {
      await held;
      await route.continue();
    });
    const tab = page.locator("#mobile-tab-wrapped");

    // The tab says that something is on its way
    await tab.click();
    await expect(tab).toHaveAttribute("aria-busy", "true");

    // Wrapped took the screen over from whatever was opened since
    await openMobileSheet(page, "filter");
    deliver();
    await expect(tab).not.toHaveAttribute("aria-busy");
    await expect(page.locator("#mobile-sheet")).toBeVisible();
    await expect(page.locator("#wrapped-modal")).toBeHidden();

    // The next press opens it as ever
    await closeMobileSheet(page);
    await tab.click();
    await expect(page.locator("#wrapped-modal")).toBeVisible();
  });

  for (const picks of [true, false]) {
    test(`Replay all ${picks ? "plays the year picked in" : "leaves open, unused,"} a Filter sheet opened while its code comes`, async ({
      page,
    }) => {
      let deliver = (): void => {};
      const held = new Promise<void>((resolve) => (deliver = resolve));
      await page.route("**/features.bundle.js*", async (route) => {
        await held;
        await route.continue();
      });
      const year = (await knownYears(page)).at(-2)!;
      await openMobileSheet(page, "more");
      await page.locator('#mobile-sheet [data-row="replay-all"]').click();
      await openMobileSheet(page, "filter");
      if (picks) {
        await chooseSheetOption(
          page.locator('.sheet-row[data-row="year"] select'),
          year,
        );
      }
      deliver();
      await expect
        .poll(() => page.evaluate(() => window.mapApp!.pendingToggles.size), {
          timeout: 20000,
        })
        .toBe(0);

      // The only place to pick a year on a phone counted as opened over the
      // replay, which never started. Unused it would close under the finger.
      const sheet = page.locator("#mobile-sheet");
      const panel = page.locator("#replay-all-controls");
      if (picks) {
        await expect(panel).toBeVisible();
        await expect(sheet).toBeHidden();
        expect(await page.evaluate(() => window.mapApp!.selectedYear)).toBe(
          year,
        );
      } else {
        await expect(sheet).toBeVisible();
        await expect(panel).toBeHidden();
      }
    });
  }

  test.describe("Wrapped", () => {
    // Stacked layout: the map is the last card and the dialog content is the
    // one scroller, unlike the desktop column in wrapped-export.spec.ts
    async function scrollToEnd(page: Page): Promise<void> {
      const content = page.locator("#wrapped-content");
      await settleAnimations(content);
      const overflow = await content.evaluate(
        (el) => el.scrollHeight - el.clientHeight,
      );
      expect(
        overflow,
        "the stacked dialog has nothing to scroll",
      ).toBeGreaterThan(0);
      await content.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      // Scrolling brings the map into view, and the browser then draws it
      // for the first time at this size. Without a GPU that is software
      // WebGL at the phone's pixel ratio, which on a CI runner keeps the
      // page busy for several seconds: the scroll had worked, but the read
      // below took 7.5 s to come back and the default 5 s ran out first.
      await expect
        .poll(() => content.evaluate((el) => el.scrollTop), {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
    }

    test("the cards and the map scroll as one column", async ({ page }) => {
      await openWrapped(page);
      const column = page.locator("#wrapped-cards-column");
      const map = page.locator("#wrapped-map-container");

      await scrollToEnd(page);

      // The desktop inner scroller is handed back, so nothing scrolls twice
      expect(
        await column.evaluate((el) => el.scrollHeight - el.clientHeight),
      ).toBe(0);
      await expect(map).toBeInViewport();
    });

    test("a video of the story is as wide as its picture (regression)", async ({
      page,
    }) => {
      await openWrapped(page);
      await page.locator("#wrapped-story").click();
      const strip = page.locator("#wrapped-story-slides");
      await expect(strip).toBeVisible();
      // As ui/storyFilmView.ts builds one, which not every browser here can
      // encode. What is in it is as wide as the video itself: Safari made
      // the tile as wide as that, and left a gap on both sides of the picture
      const [tile, picture, slide] = await strip.evaluate((el) => {
        const tile = document.createElement("section");
        tile.className = "story-film";
        const picture = document.createElement("div");
        picture.className = "story-film-picture";
        const film = document.createElement("canvas");
        [film.width, film.height] = [1080, 1920];
        picture.append(film);
        const button = document.createElement("button");
        button.className = "btn-surface";
        button.textContent = "Share video";
        tile.append(picture, button);
        el.append(tile);
        return [tile, picture, el.querySelector(".story-slide")!].map(
          (part) => {
            const { width, height } = part.getBoundingClientRect();
            return { width, height };
          },
        );
      });
      expect(tile!.width).toBeCloseTo(picture!.width, 0);
      expect(picture!.width / picture!.height).toBeCloseTo(9 / 16, 2);
      expect(tile!.height).toBeCloseTo(slide!.height, 0);
    });

    test(
      "closing it from a link puts focus on the Wrapped tab",
      {
        tag: OWN_LOAD,
      },
      async ({ page }) => {
        // Restored from the link, nothing opened it, and focus used to fall
        // to the page once it closed
        await gotoApp(page, "/?v=000000100");
        const modal = page.locator("#wrapped-modal");
        await expect(modal).toBeVisible({ timeout: 15000 });

        await page.keyboard.press("Escape");

        await expect(modal).toBeHidden();
        await expect(page.locator("#mobile-tab-wrapped")).toBeFocused();
      },
    );

    test("the bar takes taps while it fades out", async ({ page }) => {
      const modal = await openWrapped(page);
      // The fade of a page with motion, held: closed, the dialog stays
      // displayed over the bar for its length, seconds on a slow phone
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await modal.evaluate((el) => (el.style.transitionDuration = "60s"));
      await modal.locator("[data-action=closeWrapped]").click();
      await expect(modal).toHaveAttribute("hidden");
      await expect(modal).toHaveCSS("display", "flex");
      // By the stylesheet, since Chromium would pass the tap on without
      await expect(modal).toHaveCSS("pointer-events", "none");

      await page.locator("#mobile-tab-layers").click({ timeout: 10_000 });

      await expect(page.locator("#mobile-sheet")).toBeVisible();
      await expect(modal).toHaveCSS("display", "flex");
    });

    test("reopening starts at the top", async ({ page }) => {
      const modal = await openWrapped(page);
      const content = page.locator("#wrapped-content");
      await scrollToEnd(page);

      await modal.locator("[data-action=closeWrapped]").click();
      await expect(modal).toBeHidden();
      await openWrapped(page);

      // The page may still be drawing the map, see scrollToEnd
      await expect
        .poll(() => content.evaluate((el) => el.scrollTop), {
          timeout: 20_000,
        })
        .toBe(0);
      await expect(page.locator("#wrapped-title")).toBeInViewport();
    });
  });

  test.describe("More sheet", () => {
    test("opened with the keyboard it has the page's focus ring", async ({
      page,
    }) => {
      await page.locator("#mobile-tab-more").press("Enter");

      const sheet = page.locator("#mobile-sheet");
      await expect(sheet).toBeFocused();
      await expect(sheet).toHaveCSS("outline-color", "rgb(119, 205, 255)");
    });

    test("explains why replay is unavailable and what needs a selection", async ({
      page,
    }) => {
      await openMobileSheet(page, "more");

      // The row stays a live control so tapping it can explain itself, and
      // is marked unavailable so it does not read as ready while its own
      // hint says it is not
      const replay = page.locator('.sheet-row[data-row="replay"]');
      await expect(replay).toHaveAttribute("aria-disabled", "true");
      expect(
        await replay.evaluate((el) => (el as HTMLButtonElement).disabled),
        "a disabled button would not be reachable by keyboard",
      ).toBe(false);
      await expect(replay.locator(".sheet-row-hint")).toHaveText(
        "Pick flights with timing data to replay, under Flights in the statistics",
      );
      // The label dims, the hint that explains it does not
      await expect(replay).toHaveCSS("opacity", "1");
      await expect(replay.locator(".sheet-row-label")).toHaveCSS(
        "opacity",
        "0.5",
      );
      await expect(replay.locator(".sheet-row-hint")).toHaveCSS("opacity", "1");
      await expect(page.locator("#replay-btn")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(page.locator("#replay-btn")).toHaveAttribute(
        "title",
        "Pick flights with timing data to replay, under Flights in the statistics",
      );

      // Share mode needs something to share. Unavailable the way it is on
      // the desktop: announced so, and still reachable by keyboard.
      const isolate = page.locator('.sheet-row[data-row="isolate"]');
      await expect(isolate).toHaveAttribute("aria-disabled", "true");
      expect(
        await isolate.evaluate((el) => (el as HTMLButtonElement).disabled),
      ).toBe(false);
      // Forced: Playwright waits for an aria-disabled control to be enabled
      await isolate.click({ force: true });
      await expect(isolate).toHaveAttribute("aria-checked", "false");

      await expect(page.locator('.sheet-row[data-row="export"]')).toBeEnabled();
      await expect(page.locator('.sheet-row[data-row="share"]')).toBeEnabled();
    });

    test("share mode becomes available once a path is selected", async ({
      page,
    }) => {
      await selectPathForReplay(page);

      await openMobileSheet(page, "more");
      const isolate = page.locator('.sheet-row[data-row="isolate"]');
      await expect(isolate).toBeEnabled();
      await expect(isolate).toHaveAttribute("aria-checked", "false");

      await isolate.click();

      await expect(isolate).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("#isolate-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(await page.evaluate(() => window.mapApp!.isolateSelection)).toBe(
        true,
      );
    });
  });

  test.describe("Sheet dismissal and focus", () => {
    test("focus enters the sheet, Escape closes it and focus returns", async ({
      page,
    }) => {
      const tab = page.locator("#mobile-tab-layers");
      const sheet = page.locator("#mobile-sheet");

      await tab.click();

      await expect(sheet).toBeVisible();
      await expect(sheet).toBeFocused();

      await page.keyboard.press("Escape");

      await expect(sheet).toBeHidden();
      await expect(tab).toBeFocused();
      await expect(tab).not.toHaveClass(/\bactive\b/);
    });

    test("Android's Back closes a sheet, the statistics and Wrapped", async ({
      page,
      browserName,
    }) => {
      test.skip(browserName !== "chromium", "needs CloseWatcher");
      // Android's Back asks the browser's watchers first, Playwright's
      // goBack does not: they are asked to close here
      await page.addInitScript(() => {
        interface Watcher extends EventTarget {
          destroy(): void;
        }
        const Native = window.CloseWatcher as unknown as new () => Watcher;
        const w = window as unknown as { watchers: Set<Watcher> };
        w.watchers = new Set();
        window.CloseWatcher = class extends Native {
          constructor() {
            super();
            w.watchers.add(this);
            this.addEventListener("close", () => w.watchers.delete(this));
          }
          override destroy(): void {
            w.watchers.delete(this);
            super.destroy();
          }
        } as unknown as NonNullable<typeof window.CloseWatcher>;
      });
      await page.reload();
      await waitForAppReady(page);
      const back = (): Promise<void> =>
        page.evaluate(() => {
          const { watchers } = window as unknown as {
            watchers: Set<{ requestClose: () => void }>;
          };
          [...watchers].at(-1)!.requestClose();
        });

      for (const [tab, open] of [
        ["layers", "#mobile-sheet"],
        ["stats", "#stats-panel"],
        ["wrapped", "#wrapped-modal"],
      ] as const) {
        await page.locator(`#mobile-tab-${tab}`).click();
        await expect(page.locator(open)).toBeVisible();
        await back();
        await expect(page.locator(open)).toBeHidden();
      }

      // What was opened over the statistics goes first: Back closed the
      // statistics under it
      const stats = page.locator("#stats-panel");
      await page.locator("#mobile-tab-stats").click();
      await expect(stats).toBeVisible();
      for (const [row, panel] of [
        ["search", ".location-search"],
        ["local-flights", ".local-flights"],
      ] as const) {
        await openMobileSheet(page, "more");
        await page.locator(`#mobile-sheet [data-row="${row}"]`).click();
        await expect(page.locator(panel)).toBeVisible();
        await back();
        await expect(page.locator(panel)).toBeHidden();
        await expect(stats).toBeVisible();
      }
      await back();
      await expect(stats).toBeHidden();
      await expect(page.locator("#mobile-bar")).toBeVisible();
    });

    test("swapping sheets returns focus to the tab that swapped them", async ({
      page,
    }) => {
      const sheet = page.locator("#mobile-sheet");
      await page.locator("#mobile-tab-layers").click();
      await expect(sheet).toBeVisible();

      // The opener was read after the Layers sheet had closed, which had
      // already put focus back on the Layers tab
      await page.locator("#mobile-tab-filter").click();
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Escape");

      await expect(sheet).toBeHidden();
      await expect(page.locator("#mobile-tab-filter")).toBeFocused();
    });

    test("Tab stays inside the open sheet", async ({ page }) => {
      await openMobileSheet(page, "layers");
      const sheet = page.locator("#mobile-sheet");
      const rows = sheet.locator(".sheet-row");
      const close = sheet.locator(".sheet-close");

      // The close control leads the sheet, the rows follow it
      await rows.last().focus();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();

      await page.keyboard.press("Shift+Tab");
      await expect(rows.last()).toBeFocused();
    });

    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
    ] as const) {
      test(`a row that takes focus stands above the fade at ${width} x ${height}`, async ({
        page,
      }) => {
        // The browser scrolled it just into view, all of it in the fade
        await page.setViewportSize({ width, height });
        const faded: string[] = [];
        for (const name of ["layers", "more"] as const) {
          await openMobileSheet(page, name);
          const count = await page.locator("#mobile-sheet .sheet-row").count();
          for (let i = 0; i <= count; i++) {
            await page.keyboard.press("Tab");
            const row = await page.evaluate(() => {
              const body = document.querySelector(".sheet-body")!;
              const row = document.activeElement!.closest<HTMLElement>(
                ".sheet-body .sheet-row",
              );
              // At the end of the list there is no fade
              const { scrollTop, clientHeight, scrollHeight } = body;
              if (!row || scrollTop + clientHeight >= scrollHeight - 1) {
                return null;
              }
              const fade = parseFloat(
                getComputedStyle(body).getPropertyValue("--sheet-row-h"),
              );
              // A pixel of a row that is taller for its hint is no loss
              return row.getBoundingClientRect().bottom >
                body.getBoundingClientRect().bottom - fade + 2
                ? row.dataset["row"]!
                : null;
            });
            if (row !== null) faded.push(`${name}: ${row}`);
          }
          await closeMobileSheet(page);
        }
        expect(faded).toEqual([]);
      });
    }

    test("a tap on the scrim dismisses the sheet", async ({ page }) => {
      await openMobileSheet(page, "layers");

      // Away from the sheet itself, which covers the lower part of the scrim
      await page
        .locator("#mobile-sheet-scrim")
        .click({ position: { x: 10, y: 10 } });

      await expect(page.locator("#mobile-sheet")).toBeHidden();
      await expect(page.locator("#mobile-tab-layers")).not.toHaveClass(
        /\bactive\b/,
      );
    });

    test("the close control dismisses the sheet", async ({ page }) => {
      await openMobileSheet(page, "more");

      await closeMobileSheet(page);

      await expect(page.locator("#mobile-tab-more")).not.toHaveClass(
        /\bactive\b/,
      );
    });

    test("the open sheet sits above the bar and tabs stay reachable", async ({
      page,
    }) => {
      await openMobileSheet(page, "filter");

      // The sheet sits above the bar so bar tabs remain tappable for
      // swapping between sheets. Polled: the sheet slides into place.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const sheet = document.getElementById("mobile-sheet")!;
              const bar = document.getElementById("mobile-bar")!;
              const sheetBox = sheet.getBoundingClientRect();
              const barBox = bar.getBoundingClientRect();
              return sheetBox.bottom <= barBox.top + 1;
            }),
          { message: "the sheet should not overlap the bar" },
        )
        .toBe(true);
      await expect(page.locator("#mobile-sheet")).toBeVisible();

      // Tabs remain reachable while the sheet is open
      const tab = page.locator("#mobile-tab-layers");
      await expect(tab).toBeVisible();
      await tab.click();
      await expect(page.locator("#mobile-tab-layers")).toHaveClass(
        /\bactive\b/,
      );
    });
  });

  test("replay does not leave the open statistics sheet painting under it", async ({
    page,
  }) => {
    // The sheet's offsets are keyed on the bar, which replay removes from the
    // document, so the opaque panel used to cover its lower third and the
    // collapse control reappeared against the design
    await selectPathForReplay(page);
    await page.locator("#mobile-tab-stats").click();
    const rail = page.locator("#stats-rail");
    await expect(rail).toBeVisible();

    await openMobileSheet(page, "more");
    await page.locator('.sheet-row[data-row="replay"]').click();
    await expect(page.locator("#replay-controls")).toBeVisible();

    // Still the open sheet, just not painting over the replay panel
    const during = await page.evaluate(() => {
      const el = document.getElementById("stats-rail")!;
      return {
        hidden: el.hidden,
        visibility: getComputedStyle(el).visibility,
        height: el.getBoundingClientRect().height,
      };
    });
    expect(during.hidden).toBe(false);
    expect(during.height).toBeGreaterThan(200);
    expect(during.visibility).toBe("hidden");

    await page.locator("#replay-exit-btn").click();
    await expect(page.locator("#mobile-bar")).toHaveCount(1);
    await expect(rail).toBeVisible();
    // The collapse control stays hidden: the Stats tab is what closes it
    await expect(page.locator("#stats-collapse-btn")).toBeHidden();
  });

  test("replay takes the bottom edge and the bar leaves the document", async ({
    page,
  }) => {
    // A replay on a phone in software WebGL: 49 s of the project's 60 in CI
    test.setTimeout(90000);
    await selectPathForReplay(page);

    await openMobileSheet(page, "more");
    const replay = page.locator('.sheet-row[data-row="replay"]');
    // The hint is gone once a single timed flight is selected
    await expect(replay.locator(".sheet-row-hint")).toBeHidden();

    await replay.click();

    await expect(page.locator("#mobile-sheet")).toBeHidden();
    await expect(page.locator("#replay-controls")).toBeVisible();
    // The bar leaves rather than hiding in place, so it cannot keep
    // reserving the height the replay panel and attribution need
    await expect(page.locator("#mobile-bar")).toHaveCount(0);

    // The panel is usable where the bar used to be
    await playUntilProgress(page);

    const exit = page.locator("#replay-exit-btn");
    await expect(exit).toBeVisible();
    await expect(exit).toHaveAttribute("aria-label", "Close replay");
    await expectTapTargets(page, "#replay-exit-btn");

    await exit.click();

    await expect(page.locator("#replay-controls")).toBeHidden();
    // And the bar comes back once replay releases the bottom edge
    await expect(page.locator("#mobile-bar")).toHaveCount(1);
    await expect(page.locator("#mobile-bar")).toBeVisible();
  });

  test("the map keeps its attribution and github moves into More", async ({
    page,
  }) => {
    // Tile credit belongs on the map it credits, not inside a sheet
    const attribution = attributionControl(page);
    await expect(attribution).toBeVisible();
    await expect(attribution).toContainText("OpenStreetMap");
    await expect(
      page.locator('.sheet-row[data-row="attribution"]'),
    ).toHaveCount(0);

    await openMobileSheet(page, "more");
    await expect(page.locator('.sheet-row[data-row="github"]')).toBeVisible();
    await expect(page.locator("#github-footer")).toBeHidden();
  });

  test("the tile credit stands down while a sheet covers the map", async ({
    page,
  }) => {
    const attribution = attributionControl(page);
    await expect(attribution).toBeVisible();

    await openMobileSheet(page, "more");
    // It is drawn above every panel so that nothing can bury it, which over
    // an open sheet would put it on top of the sheet's own rows
    await expect(attribution).toBeHidden();

    await closeMobileSheet(page);
    await expect(attribution).toBeVisible();

    await toggleStatsPanel(page);
    await expect(attribution).toBeHidden();

    await toggleStatsPanel(page);
    await expect(attribution).toBeVisible();
  });

  test.describe("Compass and globe", () => {
    const compass = (page: Page) => page.locator("#compass-float-btn");

    test("the compass floats over the map only while it is turned or tilted", async ({
      page,
    }) => {
      await expect(compass(page)).toBeHidden();

      await setOrientation(page, { bearing: -60, pitch: 0 });
      await expect(compass(page)).toBeVisible();
      await expect(compass(page)).toHaveAccessibleName(/north up/i);
      await expectTapTargets(page, "#compass-float-btn");

      await setOrientation(page, { bearing: 0, pitch: 30 });
      await expect(compass(page)).toBeVisible();

      await compass(page).tap();

      await expect
        .poll(() => getOrientation(page))
        .toMatchObject({ bearing: 0, pitch: 0 });
      await expect(compass(page)).toBeHidden();
    });

    test("two fingers turn the map, and the compass that shows up turns it back", async ({
      page,
      browserName,
    }) => {
      test.skip(
        browserName !== "chromium",
        "The touch events are sent through the devtools protocol",
      );
      await twistRotate(page, 40);

      await expect
        .poll(async () => Math.abs((await getOrientation(page)).bearing))
        .toBeGreaterThan(20);
      await expect(compass(page)).toBeVisible();

      await compass(page).tap();

      await expect
        .poll(() => getOrientation(page))
        .toMatchObject({ bearing: 0, pitch: 0 });
    });

    test("the compass keeps clear of the bar, the chip and the screen edge", async ({
      page,
    }) => {
      await selectPathForReplay(page);
      await expect(page.locator("#selection-chip")).toBeVisible();
      await setOrientation(page, { bearing: 45, pitch: 0 });

      const box = (await compass(page).boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      for (const other of ["#selection-chip", "#mobile-bar"]) {
        const taken = (await page.locator(other).boundingBox())!;
        const apart =
          box.y >= taken.y + taken.height ||
          box.y + box.height <= taken.y ||
          box.x >= taken.x + taken.width ||
          box.x + box.width <= taken.x;
        expect(apart, `the compass overlaps ${other}`).toBe(true);
      }
    });

    test("the Layers sheet switches to the globe and back", async ({
      page,
    }) => {
      await toggleLayer(page, "globe");
      await expect
        .poll(() => getOrientation(page))
        .toMatchObject({ projection: "globe" });

      await openMobileSheet(page, "layers");
      await expect(layerSwitch(page, "globe")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await closeMobileSheet(page);

      await toggleLayer(page, "globe");
      await expect
        .poll(() => getOrientation(page))
        .toMatchObject({ projection: "mercator" });
    });

    test("a turned map with its compass has no WCAG A/AA violations", async ({
      page,
    }) => {
      await setOrientation(page, { bearing: 45, pitch: 30 });
      await expect(compass(page)).toBeVisible();

      await expectNoA11yViolations(page, "mobile compass");
    });
  });

  test.describe("The tip of the 3D view", () => {
    // A phone that has never had it (see the fixture)
    test.use({ threeDTip: "fresh" });

    test("comes with the first flight picked, and its 3D button turns 3D on", async ({
      page,
    }) => {
      // The ribbons of the 3D view at a phone's pixel ratio in software
      // WebGL: even without the relief it took 24 to 45 s of the 60 s on
      // green runs
      test.slow();
      // The 3D view the tip turns on is not what is looked at, and its
      // relief on a phone's pixel ratio in software WebGL took this test
      // to within seconds of its timeout
      await holdElevationTiles(page);
      const tip = toastMessage(page, "Turn on 3D to lift the flights");
      await toggleStatsPanel(page);
      await page.locator("#flights-tab").click();
      await page
        .locator("#flight-list-panel tbody .flight-btn")
        .first()
        .click();

      await expect(tip).toBeVisible();
      // Over the map, clear of the bar
      const bar = (await page.locator("#mobile-bar").boundingBox())!;
      await expect
        .poll(async () => {
          const box = (await tip.boundingBox())!;
          return box.y + box.height <= bar.y;
        })
        .toBe(true);

      await tip.getByRole("button", { name: "3D", exact: true }).click();

      await expect(page.locator("#three-d-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(tip).toHaveCount(0);
      // Remembered, so it does not come on this phone again
      expect(
        await page.evaluate(
          (key) => localStorage.getItem(key),
          THREE_D_TIP_KEY,
        ),
      ).toBe("1");
    });
  });

  test.describe("The tip of the 3D view and the sheets", () => {
    test.use({ threeDTip: "fresh" });

    test("goes as a sheet opens, whose rows it lay over", async ({ page }) => {
      const tip = toastMessage(page, "Turn on 3D to lift the flights");
      await toggleStatsPanel(page);
      await page.locator("#flights-tab").click();
      await page
        .locator("#flight-list-panel tbody .flight-btn")
        .first()
        .click();
      await expect(tip).toBeVisible();

      await openMobileSheet(page, "more");

      // Well before the eight seconds it has
      await expect(tip).toHaveCount(0, { timeout: 3000 });
    });
  });

  test.describe("Accessibility", () => {
    test("the idle page has no WCAG A/AA violations", async ({ page }) => {
      await expect(page.locator("#mobile-bar")).toBeVisible();

      await expectNoA11yViolations(page, "mobile idle");
    });

    test("the open sheet has no WCAG A/AA violations", async ({ page }) => {
      await openMobileSheet(page, "layers");

      await expectNoA11yViolations(page, "mobile sheet");
    });

    test("the filter sheet has no WCAG A/AA violations", async ({ page }) => {
      // The Layers sheet holds no <select>, so scanning only that one left
      // the mirrored dropdowns and their labels unscanned
      await openMobileSheet(page, "filter");
      await expect(page.locator("#mobile-sheet select")).not.toHaveCount(0);

      await expectNoA11yViolations(page, "mobile filter sheet");
    });

    test("the More sheet has no WCAG A/AA violations", async ({ page }) => {
      // Its rows carry hints shown under their labels (Replay's says what
      // it needs), which the other two sheets' rows hardly show
      await openMobileSheet(page, "more");
      await expect(
        page.locator("#mobile-sheet .sheet-row-hint:visible"),
      ).not.toHaveCount(0);

      await expectNoA11yViolations(page, "mobile More sheet");
    });

    test("every mirrored dropdown is named by its own row label", async ({
      page,
    }) => {
      await openMobileSheet(page, "filter");

      const named = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLSelectElement>("#mobile-sheet select"),
        ).map((select) => {
          const id = select.getAttribute("aria-labelledby");
          const label = id ? document.getElementById(id) : null;
          return {
            labelled: !!id,
            resolves: !!label,
            text: label?.textContent?.trim() ?? null,
          };
        }),
      );

      expect(named.length).toBeGreaterThan(0);
      for (const entry of named) {
        expect(entry.labelled).toBe(true);
        expect(entry.resolves).toBe(true);
        expect(entry.text).toBeTruthy();
      }
    });

    /** The airports outside the window or under the bar */
    const airportsCutOff = (page: Page): Promise<string[]> =>
      page.evaluate(() => {
        const { top } = document
          .getElementById("mobile-bar")!
          .getBoundingClientRect();
        return Object.entries(window.mapApp!.airportMarkers)
          .filter(([, marker]) => {
            const { x, y } = window.mapApp!.map!.project(marker.getLatLng());
            return x < 0 || x > innerWidth || y < 0 || y > top;
          })
          .map(([name]) => name);
      });

    /** Turn the phone sideways, and wait for what the app does on it */
    async function turnSideways(page: Page): Promise<void> {
      await page.setViewportSize({ width: 932, height: 370 });
      await expect
        .poll(() => page.evaluate(() => window.mapApp!.map!.getCanvas().width))
        .toBeGreaterThan(900);
      // A frame after the map has the size (MapApp.followWindowSize)
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
    }

    test("a phone turned on the start view still shows every airport", async ({
      page,
    }) => {
      const cutOff = () => airportsCutOff(page);
      await page.setViewportSize({ width: 430, height: 739 });
      await expect.poll(cutOff).toEqual([]);
      const zoom = () => page.evaluate(() => window.mapApp!.map!.getZoom());
      await page.setViewportSize({ width: 932, height: 370 });
      await expect.poll(cutOff).toEqual([]);
      // As Reset view says, which had no way back to offer
      expect(await page.evaluate(() => window.mapApp!.isReset())).toBe(true);
      const sideways = await zoom();

      await page.setViewportSize({ width: 430, height: 739 });
      await expect.poll(cutOff).toEqual([]);
      // Not left at the zoom of the window held sideways either
      await expect.poll(zoom).toBeGreaterThan(sideways);
    });

    for (const reducedMotion of ["reduce", "no-preference"] as const) {
      test(`a phone turned during Replay all shows every airport after it (${reducedMotion})`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion });
        await page.setViewportSize({ width: 430, height: 739 });
        await expect.poll(() => airportsCutOff(page)).toEqual([]);
        await openMobileSheet(page, "more");
        await page.locator('#mobile-sheet [data-row="replay-all"]').click();
        await expect(page.locator("#replay-all-controls")).toBeVisible();

        await turnSideways(page);
        await page.keyboard.press("Escape");
        await expect(page.locator("#replay-all-controls")).toBeHidden();

        await expect.poll(() => airportsCutOff(page)).toEqual([]);
        // Dimmed, Reset view would have offered no way there
        await expect
          .poll(() => page.evaluate(() => window.mapApp!.isReset()))
          .toBe(true);
      });
    }

    test("a phone turned under an airport's popup keeps the popup in view", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 430, height: 739 });
      await waitForPathData(page);
      await openAirportPopup(page, await busiestAirport(page));
      await expect(mapPopupContent(page)).toBeVisible();

      await page.setViewportSize({ width: 932, height: 370 });

      await expect
        .poll(() =>
          mapPopupContent(page).evaluate((popup) => {
            const { top, bottom } = popup.getBoundingClientRect();
            const bar = document.getElementById("mobile-bar")!;
            return [top >= 0, bottom <= bar.getBoundingClientRect().top];
          }),
        )
        .toEqual([true, true]);
    });

    test("the flights of a popup stay clear of the profile of the selected one", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await waitForPathData(page);
      const airport = await busiestAirport(page);
      await selectPathForReplay(page);
      await expect(page.locator("#flight-profile")).toBeVisible();

      await openAirportPopup(page, airport);

      // The profile lay over the list, and took its taps
      const second = mapPopupContent(page).locator(".popup-flight").nth(1);
      await expect
        .poll(() =>
          second.evaluate((row) => {
            const { left, width, top, height } = row.getBoundingClientRect();
            return row.contains(
              document.elementFromPoint(left + width / 2, top + height / 2),
            );
          }),
        )
        .toBe(true);
    });

    test("a phone turned far from an open popup stays where it was moved to", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 430, height: 739 });
      await openAirportPopup(page, await busiestAirport(page));
      await expect(mapPopupContent(page)).toBeVisible();
      const longitude = () =>
        page.evaluate(() => window.mapApp!.map!.getCenter().lng);
      await page.evaluate(() => window.mapApp!.map!.panBy([600, 0]));
      const moved = await longitude();

      await turnSideways(page);

      expect(await longitude()).toBeCloseTo(moved, 6);
    });

    test("phone replay keeps non-home airports on the map", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await activateReplay(page);
      await expect(page.locator("#replay-view-btn")).toBeHidden();
      await expect(
        page
          .locator(".airport-marker-root:not(.is-home) .airport-marker:visible")
          .first(),
      ).toBeVisible();
    });

    test("a replay on a phone held sideways shows the aircraft above its panel", async ({
      page,
    }) => {
      await activateReplay(page);
      const panel = page.locator("#replay-controls");
      const upright = (await panel.boundingBox())!;

      // Turned while the whole flight shows, which has to come back into
      // the little height there is
      await page.setViewportSize({ width: 750, height: 342 });
      await expect
        .poll(async () => (await panel.boundingBox())!.height)
        .toBeLessThan(upright.height * 0.6);
      const { y: top } = (await panel.boundingBox())!;
      expect(top).toBeGreaterThan(342 / 3);

      for (const share of [0, 0.2, 0.5, 0.8]) {
        await expect
          .poll(() =>
            page.evaluate((share) => {
              const app = window.mapApp!;
              app.replayManager!.seekReplay(
                String(app.replayState.maxTime * share),
              );
              const box = document
                .querySelector(".replay-airplane-root")!
                .getBoundingClientRect();
              return [box.top > 0, (box.top + box.bottom) / 2];
            }, share),
          )
          .toEqual([true, expect.any(Number)]);
        const airplane = (await page
          .locator(".replay-airplane-root")
          .boundingBox())!;
        expect(
          airplane.y + airplane.height / 2,
          `the aircraft at ${share} of the flight`,
        ).toBeLessThan(top);
      }

      // Its controls stand on one row, clear of the close in the corner
      const exit = (await page.locator("#replay-exit-btn").boundingBox())!;
      const chase = (await page.locator("#replay-chase-btn").boundingBox())!;
      const play = (await page.locator("#replay-play-btn").boundingBox())!;
      expect(chase.y).toBe(play.y);
      expect(chase.x + chase.width).toBeLessThanOrEqual(exit.x);
    });

    test("the clock of several flights shows on a small phone held sideways", async ({
      page,
    }) => {
      // Beside the buttons the ellipsis cut the elapsed time, which is
      // nowhere else in the panel
      await page.setViewportSize({ width: 568, height: 320 });
      await selectFlightsForReplay(page, 3);
      await openMobileSheet(page, "more");
      await page.locator('.sheet-row[data-row="replay"]').click();
      const time = page.locator("#replay-time-display");
      await expect(time).toHaveText(/^1 of 3, .+: \d+:\d\d:\d\d in$/);
      for (const width of [568, 600, 640, 667, 844]) {
        await page.setViewportSize({ width, height: 320 });
        expect(
          await time.evaluate((el) => el.scrollWidth <= el.clientWidth),
          `the time fits at ${width} px`,
        ).toBe(true);
      }
    });

    test("the clock of one flight stays beside the buttons on a small phone held sideways", async ({
      page,
    }) => {
      // On a line of its own it took more of the little height there is
      await page.setViewportSize({ width: 568, height: 320 });
      await activateReplay(page);
      const play = (await page.locator("#replay-play-btn").boundingBox())!;
      const time = (await page.locator("#replay-time-display").boundingBox())!;
      expect(time.x).toBeGreaterThanOrEqual(play.x + play.width);
      expect(time.y).toBeGreaterThanOrEqual(play.y);
      expect(time.y + time.height).toBeLessThanOrEqual(play.y + play.height);
    });

    test("the replay's controls stay reachable at 400% zoom", async ({
      page,
    }) => {
      await activateReplay(page);
      // 1280 x 1024 at 400%, the reflow case of WCAG 1.4.10: the panel is
      // taller than the window and has to scroll itself
      await page.setViewportSize({ width: 320, height: 256 });
      const exit = page.locator("#replay-exit-btn");
      const play = page.locator("#replay-play-btn");
      await expect(exit).toBeInViewport({ ratio: 1 });
      await expect(play).toBeInViewport({ ratio: 1 });
      const readout = page.locator("#replay-readout");
      await readout.scrollIntoViewIfNeeded();
      await expect(readout).toBeInViewport({ ratio: 1 });
      await play.click();
      await expect(page.locator("#replay-pause-btn")).toBeVisible();
      await exit.click();
      await expect(page.locator("#replay-controls")).toBeHidden();
    });

    test("the replay's controls fit one row on the narrowest phone", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await activateReplay(page);
      const boxes = await page.evaluate(() =>
        [
          "replay-play-btn",
          "replay-stop-btn",
          "replay-speed",
          "replay-autozoom-btn",
          "replay-chase-btn",
          "replay-time-display",
          "replay-exit-btn",
          "replay-controls-inner",
        ].map((id) => {
          const el = document.getElementById(id)!;
          const { top, bottom, left, right } = el.getBoundingClientRect();
          const fits = el.scrollWidth <= el.clientWidth;
          return { top, bottom, left, right, fits };
        }),
      );
      const [play, stop, speed, zoom, chase, time, exit, inner] = boxes;
      for (const control of [stop, speed, zoom, chase]) {
        expect(control!.top).toBe(play!.top);
      }
      // From edge to edge, as the chart and the readout under them
      expect(play!.left).toBeCloseTo(inner!.left);
      expect(chase!.right).toBeCloseTo(inner!.right);
      // Under the close, and the time in full beside it
      expect(play!.top).toBeGreaterThanOrEqual(exit!.bottom);
      expect(time!.bottom).toBeLessThanOrEqual(play!.top);
      expect(time!.fits).toBe(true);
    });

    test("leaving replay hands focus back to a control that is on screen", async ({
      page,
    }) => {
      // The desktop replay button lives inside the hidden left column here,
      // so returning focus to it would drop focus to the body
      await activateReplay(page);
      await page.locator("#replay-exit-btn").click();
      await expect(page.locator("#mobile-bar")).toHaveCount(1);

      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        return {
          id: el?.id ?? null,
          onScreen: !!el && (el as HTMLElement).offsetParent !== null,
        };
      });
      expect(focused.id).toBe("mobile-tab-more");
      expect(focused.onScreen).toBe(true);
    });
  });

  for (const [width, height] of [
    [320, 568],
    [360, 740],
    [844, 390],
  ] as const) {
    test.describe(`An airport's popup at ${width} x ${height}`, () => {
      test.use({ viewport: { width, height } });

      test("opens with its title and its close button above the bar", async ({
        page,
      }) => {
        // The pan for what stuck out at the bottom took the title off the
        // top, and the one sideways hung the popup half off a small phone
        await openAirportPopup(page, await busiestAirport(page));
        const popup = mapPopupContent(page);
        await expect(popup.locator(".popup-flight").first()).toBeVisible();

        const bar = (await page.locator("#mobile-bar").boundingBox())!;
        await expect
          .poll(async () => {
            const box = (await popup.boundingBox())!;
            return (
              box.x >= 0 &&
              box.y >= 0 &&
              box.x + box.width <= width &&
              box.y + box.height <= bar.y
            );
          })
          .toBe(true);
        await mapPopupCloseButton(page).tap();
        await expect(popup).toHaveCount(0);
      });

      test("closes with its button once a flight in its list is ticked", async ({
        page,
      }) => {
        // Sideways, the selection chip came up over the popup's title, with
        // its Clear on the close button: the tap cleared the selection
        await openAirportPopup(page, await busiestAirport(page));
        const popup = mapPopupContent(page);
        await popup.locator('.popup-flights [type="checkbox"]').first().tap();
        const chosen = (): Promise<number> =>
          page.evaluate(() => window.mapApp!.selectedPathIds.size);
        await expect.poll(chosen).toBe(1);

        await mapPopupCloseButton(page).tap();

        await expect(popup).toHaveCount(0);
        expect(await chosen()).toBe(1);
        await expect(page.locator("#selection-chip")).toBeVisible();
      });
    });
  }

  test.describe("Held sideways", () => {
    test.use({ viewport: { width: 844, height: 390 } });

    test("the Layers sheet stands beside the map and shows half its rows", async ({
      page,
    }) => {
      // Half the height, as upright, left room for the first row alone
      await openMobileSheet(page, "layers");
      const sheet = page.locator("#mobile-sheet");
      const box = (await sheet.boundingBox())!;
      expect(box.x, "the map stays in sight beside the sheet").toBeGreaterThan(
        0,
      );
      await expect
        .poll(() =>
          sheet.evaluate((element) => {
            const frame = element.getBoundingClientRect();
            return [...element.querySelectorAll(".sheet-row")].filter((row) => {
              const { top, bottom } = row.getBoundingClientRect();
              return top >= frame.top && bottom <= frame.bottom;
            }).length;
          }),
        )
        .toBeGreaterThanOrEqual(4);
    });

    test("a toast stands on the map beside the sheet", async ({ page }) => {
      // Centred on the window, it covered the rows of the sheet at the
      // right edge: a year that fails to load says so with the sheet open
      const years = await knownYears(page);
      const current = await page.locator("#year-select").inputValue();
      const other = years.find((year) => year !== current);
      test.skip(other === undefined, "the site has a single year");
      await page.route(`**/data/${other}/data.json`, (route) => route.abort());

      await openMobileSheet(page, "filter");
      await chooseSheetOption(
        page.locator('.sheet-row[data-row="year"] select'),
        other!,
      );
      const toast = toastMessage(
        page,
        `Could not load the flights of ${other}`,
      );
      await expect(toast).toBeVisible();
      const sheet = page.locator("#mobile-sheet");
      await expect(sheet).toBeVisible();
      const frame = (await sheet.boundingBox())!;
      const box = (await toast.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(frame.x);

      // Clear of the notch as well: a sideways iPhone has an inset on
      // either side, which the page runs under (viewport-fit=cover)
      const insets = (value: string | null): Promise<void> =>
        page.evaluate((inset) => {
          for (const side of ["left", "right"]) {
            const name = `--safe-${side}`;
            const root = document.documentElement.style;
            if (inset) root.setProperty(name, inset);
            else root.removeProperty(name);
          }
        }, value);
      await insets("59px");
      const notched = (await sheet.boundingBox())!;
      const clear = (await toast.boundingBox())!;
      expect(clear.x).toBeGreaterThanOrEqual(59);
      expect(clear.x + clear.width).toBeLessThanOrEqual(notched.x);
      await insets(null);

      // Where the map beside the sheet is too narrow for one (a phone's
      // split screen), it stands over the window again: kept to the map,
      // its words ran out of a toast 36 px wide
      await page.setViewportSize({ width: 412, height: 400 });
      await expect(sheet).toBeVisible();
      const narrow = (await toast.boundingBox())!;
      expect(narrow.x).toBeGreaterThanOrEqual(0);
      expect(narrow.x + narrow.width).toBeLessThanOrEqual(412);
      expect(
        await toast.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
        "its words fit in it",
      ).toBe(true);

      // The failed load is the point of this test (see the Filter sheet's)
      errors.consoleErrors = errors.consoleErrors.filter(
        (text) =>
          !text.includes(`data/${other}/data.json`) &&
          !text.includes("net::ERR_FAILED"),
      );
    });

    test("the idle page and the open sheet have no WCAG A/AA violations", async ({
      page,
    }) => {
      await expect(page.locator("#mobile-bar")).toBeVisible();
      await expectNoA11yViolationsCrowded(page, "sideways idle");

      await openMobileSheet(page, "layers");
      await expectNoA11yViolationsCrowded(page, "sideways sheet");
    });
  });

  test.describe("On the narrowest phone", () => {
    test.use({ viewport: { width: 320, height: 568 } });

    test("the idle page has no WCAG A/AA violations", async ({ page }) => {
      await expect(page.locator("#mobile-bar")).toBeVisible();
      await expectNoA11yViolationsCrowded(page, "320 px idle");
    });
  });
});

/**
 * What the page looks like where no functional test would notice: the face
 * and weight of its figures, the system's contrast and forced colours, and
 * the focus ring on the map.
 *
 * The visual snapshots compare a few states pixel by pixel in one image;
 * these ask the browser for the styles it settled on, so they also reach
 * the states the snapshots leave out, and run everywhere.
 */
import { test, expect, type Locator, type Page } from "./fixtures";
import {
  activateReplay,
  findSegmentFarFromAirports,
  gotoApp,
  openWrapped,
  toggleStatsPanel,
  waitForPathData,
} from "./helpers";
import {
  focusAirportMarker,
  mapPopupContent,
  openAirportPopup,
  segmentDetails,
} from "./map";

/** The first family each element found asks for */
function faces(found: Locator): Promise<string[]> {
  return found.evaluateAll((elements) =>
    elements.map((element) =>
      getComputedStyle(element).fontFamily.split(",")[0]!.replaceAll('"', ""),
    ),
  );
}

/**
 * The monospace elements on show, by class, that ask for a weight above the
 * one the face ships at, and how many were looked at
 */
function heavyFigures(page: Page): Promise<{ seen: number; heavy: string[] }> {
  return page.evaluate(() => {
    let seen = 0;
    const heavy: string[] = [];
    for (const element of document.querySelectorAll("body *")) {
      const style = getComputedStyle(element);
      if (!/^"?IBM Plex Mono/.test(style.fontFamily)) continue;
      if (!element.checkVisibility()) continue;
      seen++;
      if (Number(style.fontWeight) > 500) {
        heavy.push(element.id || element.getAttribute("class") || "");
      }
    }
    return { seen, heavy };
  });
}

test.describe("Appearance", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test("the figures of a flight's tooltip are monospace, its words are not", async ({
    page,
  }) => {
    await waitForPathData(page);
    const at = await findSegmentFarFromAirports(page);
    await page.mouse.move(at!.x, at!.y);
    const details = segmentDetails(page).first();
    await expect(details).toContainText("kt");

    const figures = details.locator(
      ".popup-coords, .popup-track, .popup-metric-value, .popup-metric-unit",
    );
    expect(new Set(await faces(figures))).toEqual(new Set(["IBM Plex Mono"]));
    const words = details.locator(".popup-section-label, .popup-header span");
    expect(new Set(await faces(words))).toEqual(new Set(["Inter"]));
  });

  test("the build line of the statistics is in one face", async ({ page }) => {
    await toggleStatsPanel(page);

    const build = page.locator(".stats-build, .stats-build *");
    expect(await build.count()).toBeGreaterThan(1);
    expect(new Set(await faces(build))).toEqual(new Set(["IBM Plex Mono"]));
  });

  // IBM Plex Mono ships at 500 alone (scripts/vendor.js): anything heavier is
  // a bold the browser would have to make up, which the page switches off
  test("no figure asks for a weight its face does not have", async ({
    page,
  }) => {
    test.slow();
    const expectNoneHeavy = async (where: string) => {
      const { seen, heavy } = await heavyFigures(page);
      expect(seen, where).toBeGreaterThan(0);
      expect(heavy, where).toEqual([]);
    };
    expect(
      await page.evaluate(
        () => getComputedStyle(document.body).fontSynthesisWeight,
      ),
    ).toBe("none");

    await toggleStatsPanel(page);
    await expectNoneHeavy("statistics");
    await toggleStatsPanel(page);
    await openWrapped(page);
    await expectNoneHeavy("Wrapped");
    await page.keyboard.press("Escape");
    await expect(page.locator("#wrapped-modal")).toBeHidden();
    await activateReplay(page);
    await expectNoneHeavy("replay");
  });

  test("raised contrast lifts the muted text and draws every panel's border", async ({
    page,
  }) => {
    await page.emulateMedia({ contrast: "more" });
    const colors = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ["muted", "dim", "secondary"].map((role) =>
        style.getPropertyValue(`--color-text-${role}`),
      );
    });
    expect(new Set(colors).size).toBe(1);

    for (const [button, panel] of [
      ["#search-btn", ".location-search"],
      ["#local-flights-btn", ".local-flights"],
    ] as const) {
      await page.locator(button).click();
      await expect(page.locator(panel)).toBeVisible();
      await expect(page.locator(panel)).toHaveCSS("border-top-width", "2px");
      await page.keyboard.press("Escape");
    }
  });

  test("forced colours keep the chosen tab, the bars and the switches apart", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    /** How the switch at the end of a layer's row is filled */
    const switchOf = (button: string) =>
      page.locator(`.control-row:has(> ${button})`).evaluate((row) => {
        const style = getComputedStyle(row, "::after");
        return `${style.borderTopWidth} ${style.backgroundImage}`;
      });
    const off = await switchOf("#altitude-btn");
    expect(off).toMatch(/^1px radial-gradient/);
    const on = await switchOf("#heatmap-btn");
    expect(on).toMatch(/^1px radial-gradient/);
    expect(on).not.toBe(off);

    await toggleStatsPanel(page);
    const styleOf = (selector: string, property: string) =>
      page
        .locator(selector)
        .first()
        .evaluate(
          (element, name) => getComputedStyle(element).getPropertyValue(name),
          property,
        );
    // Underlined in the page's own colour is not underlined
    const tabs = "#stats-rail-tabs [role=tab]";
    const canvas = await styleOf(".stats-body progress", "background-color");
    expect(
      await styleOf(`${tabs}[aria-selected=false]`, "border-bottom-color"),
    ).toBe(canvas);
    expect(
      await styleOf(`${tabs}[aria-selected=true]`, "border-bottom-color"),
    ).not.toBe(canvas);
    expect(await styleOf(".stats-body progress", "border-top-width")).toBe(
      "1px",
    );
  });

  // Both, as the map stays dark and only the panels follow the theme
  for (const colorScheme of ["dark", "light"] as const) {
    test(`forced colours keep the timelines and the airplane of a replay in a ${colorScheme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ forcedColors: "active", colorScheme });
      const styleOf = (selector: string, property: string) =>
        page
          .locator(selector)
          .evaluate(
            (element, name) => getComputedStyle(element).getPropertyValue(name),
            property,
          );
      /** What the system draws text in on the page */
      const text = await styleOf("body", "color");
      expect(text).toBe(
        colorScheme === "dark" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)",
      );

      await activateReplay(page);
      expect(await styleOf(".profile-cursor", "stroke")).toBe(text);
      expect(await styleOf(".profile-line", "stroke")).toBe(text);
      expect(await styleOf("#replay-slider", "background-color")).toBe(text);
      // --color-text, as without forced colours: light on the dark map
      expect(await styleOf(".replay-airplane-icon", "color")).toBe(
        "rgb(242, 242, 242)",
      );
      await page.locator("#replay-exit-btn").click();

      await page.locator("#replay-all-btn").click();
      await expect(page.locator("#replay-all-time")).toBeVisible();
      expect(await styleOf("#replay-all-time", "background-color")).toBe(text);
    });
  }

  test("the focus ring of an airport stands on a dark band", async ({
    page,
  }) => {
    const ring = () =>
      page.evaluate(() => {
        // The code of an airport is drawn by its face, inside the button
        const focused = document.activeElement!;
        const drawn = focused.matches(".airport-code")
          ? focused.firstElementChild!
          : focused;
        const { outlineStyle, outlineWidth, outlineOffset, boxShadow } =
          getComputedStyle(drawn);
        return { outlineStyle, outlineWidth, outlineOffset, boxShadow };
      });
    const banded = {
      outlineStyle: "solid",
      outlineWidth: "2px",
      outlineOffset: "1px",
      // --color-map-bg, 2px wider than the ring
      boxShadow: "rgb(11, 17, 26) 0px 0px 0px 5px",
    };
    const name = await page.evaluate(
      () => Object.keys(window.mapApp!.airportMarkers)[0]!,
    );
    // A key first, or focus() counts as a pointer's and draws no ring
    await page.keyboard.press("Tab");
    await focusAirportMarker(page, name);
    expect(await ring()).toEqual(banded);

    // The code of the home airport has a dark edge of its own. It takes the
    // focus where the dot has no room, as under the airplane of a replay
    await page.evaluate(() => {
      const code = document.querySelector<HTMLElement>(
        ".is-home .airport-code",
      )!;
      code.closest(".airport-code-arm")!.classList.remove("is-hidden");
      code.tabIndex = 0;
      code.focus();
    });
    await expect(page.locator(".is-home .airport-code")).toBeFocused();
    expect(await ring()).toEqual(banded);
  });

  test("the GitHub button lines up with the toolbar beside it", async ({
    page,
  }) => {
    const toolbar = (await page.locator("#quick-tools").boundingBox())!;
    const footer = (await page.locator("#github-footer").boundingBox())!;
    expect(footer.y).toBeCloseTo(toolbar.y, 1);
    expect(footer.height).toBeCloseTo(toolbar.height, 1);
  });

  test("nothing square is drawn in the rounded corners of a popup", async ({
    page,
  }) => {
    const name = await page.evaluate(
      () => Object.keys(window.mapApp!.airportMarkers)[0]!,
    );
    await openAirportPopup(page, name);
    const content = mapPopupContent(page);
    await expect(content).toHaveCSS("border-top-left-radius", "14px");
    const container = content.locator(".popup-container");
    await expect(container).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(container).toHaveCSS("border-top-left-radius", "14px");
  });
});

test.describe("Appearance under a finger", () => {
  // A tablet wide enough for the columns
  test.use({
    viewport: { width: 1100, height: 800 },
    hasTouch: true,
    isMobile: true,
  });

  test("the Layers heading does not stay lit after a tap", async ({ page }) => {
    await gotoApp(page);
    const layers = page.locator("#layers-disclosure");
    await layers.tap();
    await expect(layers).toHaveAttribute("aria-expanded", "false");
    await expect(layers).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });
});

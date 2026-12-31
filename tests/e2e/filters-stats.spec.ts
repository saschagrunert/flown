import { test, expect } from "./fixtures";
import {
  busiestAirport,
  centerOnAirport,
  mapPopup,
  openAirportPopup,
} from "./map";
import {
  gotoApp,
  knownYears,
  selectPathForReplay,
  togglePathSelection,
  waitForAircraftFilter,
  waitForStatsContent,
  waitForYearFilter,
} from "./helpers";

test.describe("Filters and Statistics", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test("the layer controls collapse and reopen from the keyboard", async ({
    page,
  }) => {
    const layers = page.locator("#layers-disclosure");
    await layers.press("Enter");
    await expect(layers).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#heatmap-btn")).toBeHidden();
    await expect(page.locator("#year-select")).toBeVisible();
    await layers.press("Space");
    await expect(page.locator("#heatmap-btn")).toBeVisible();
  });

  test("year filter dropdown lists all known years", async ({ page }) => {
    await expect(page.locator("#year-filter")).toBeVisible();

    const yearSelect = page.locator("#year-select");
    await expect(yearSelect).toBeVisible();

    const values = await yearSelect
      .locator("option")
      .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
    expect(values).toEqual(["all", ...(await knownYears(page))]);
  });

  test("aircraft filter dropdown has options", async ({ page }) => {
    await expect(page.locator("#aircraft-filter")).toBeVisible();

    const aircraftSelect = page.locator("#aircraft-select");
    await expect(aircraftSelect).toBeVisible();
    expect(
      await aircraftSelect.locator("option").count(),
    ).toBeGreaterThanOrEqual(2);
  });

  test("year filter changes data", async ({ page }) => {
    const yearSelect = page.locator("#year-select");
    const year = (await knownYears(page))[0]!;

    await yearSelect.selectOption(year);
    await waitForYearFilter(page, year);

    await expect(yearSelect).toHaveValue(year);
    const years = await page.evaluate(() =>
      Array.from(
        new Set(window.mapApp!.currentData!.path_info.map((p) => p.year)),
      ),
    );
    expect(years).toEqual([Number(year)]);
  });

  test("aircraft filter has options and can be changed", async ({ page }) => {
    const aircraftSelect = page.locator("#aircraft-select");
    const options = aircraftSelect.locator("option");
    expect(await options.count()).toBeGreaterThanOrEqual(2);

    const secondOption = (await options.nth(1).getAttribute("value"))!;
    await aircraftSelect.selectOption(secondOption);
    await waitForAircraftFilter(page, secondOption);

    await expect(aircraftSelect).toHaveValue(secondOption);
  });

  test("statistics panel opens and closes", async ({ page }) => {
    const statsBtn = page.locator("#stats-btn");
    const statsPanel = page.locator("#stats-panel");

    await expect(statsPanel).toBeHidden();

    await statsBtn.click();
    await expect(statsPanel).toBeVisible();

    await statsBtn.click();
    await expect(statsPanel).toBeHidden();
  });

  test("statistics open as a rail and the left column slides past it", async ({
    page,
  }) => {
    const rail = page.locator("#stats-rail");
    const column = page.locator("#left-buttons");
    const collapse = page.locator("#stats-collapse-btn");

    await expect(rail).toHaveAttribute("hidden", "");
    const closedLeft = (await column.boundingBox())!.x;

    await page.locator("#stats-btn").click();

    await expect(rail).not.toHaveAttribute("hidden", "");
    await expect(page.locator("body")).toHaveClass(/stats-open/);
    // The controls keep their labels and their size, they only move over
    await expect(page.locator("#stats-btn .control-label")).toBeVisible();
    await expect(page.locator("#stats-btn svg.icon")).toHaveAttribute(
      "width",
      "16",
    );
    // Poll until the slide transition has finished
    await expect
      .poll(async () => {
        const rBox = await rail.boundingBox();
        const cBox = await column.boundingBox();
        return rBox && cBox ? cBox.x >= rBox.x + rBox.width : false;
      })
      .toBe(true);

    // The rail carries its own way back
    await collapse.click();

    await expect(rail).toHaveAttribute("hidden", "");
    await expect(page.locator("#stats-btn svg.icon")).toHaveAttribute(
      "width",
      "16",
    );
    await expect
      .poll(async () => {
        const box = await column.boundingBox();
        return box ? Math.round(box.x) : -1;
      })
      .toBe(Math.round(closedLeft));
  });

  test("statistics panel does not cover the left button column", async ({
    page,
  }) => {
    await page.locator("#stats-btn").click();
    const panel = page.locator("#stats-panel");
    await expect(panel).toBeVisible();

    // Poll until the slide transition has finished
    await expect
      .poll(async () => {
        const pBox = await panel.boundingBox();
        const sBtn = await page.locator("#stats-btn").boundingBox();
        return pBox && sBtn
          ? sBtn.x >= pBox.x + pBox.width || sBtn.x + sBtn.width <= pBox.x
          : false;
      })
      .toBe(true);

    const panelBox = (await panel.boundingBox())!;
    for (const selector of ["#stats-btn", "#export-btn", "#replay-btn"]) {
      const box = (await page.locator(selector).boundingBox())!;
      const overlaps =
        box.x < panelBox.x + panelBox.width &&
        box.x + box.width > panelBox.x &&
        box.y < panelBox.y + panelBox.height &&
        box.y + box.height > panelBox.y;
      expect(overlaps, `${selector} is covered by the stats panel`).toBe(false);
    }
  });

  test("the statistics keep their layout while they fade out", async ({
    page,
  }) => {
    await page.locator("#stats-btn").click();
    await waitForStatsContent(page);
    const rail = page.locator("#stats-rail");
    const header = page.locator("#stats-rail-header");
    const open = await header.boundingBox();
    // The fade of a page with motion, held
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await rail.evaluate((el) => (el.style.transitionDuration = "60s"));

    await page.locator("#stats-btn").click();

    await expect(rail).toHaveAttribute("hidden");
    await expect(rail).toHaveCSS("display", "flex");
    expect(await header.boundingBox()).toEqual(open);
  });

  for (const [width, height] of [
    [1024, 768],
    [1366, 625],
  ] as const) {
    test(`the flight time shows at ${width} x ${height}`, async ({ page }) => {
      // Too small for the start view of a wide window: no total stood there
      await page.setViewportSize({ width, height });
      await expect(page.locator(".flight-overview .overview-time")).toHaveText(
        /\d/,
      );
      await expect(
        page.locator(".flight-overview .overview-time"),
      ).toBeVisible();
      // And no control is pushed out of the column, above a legend either
      await page.locator("#altitude-btn").click();
      await expect(page.locator("#altitude-legend")).toBeVisible();
      await expect(page.locator("#left-buttons")).not.toHaveClass(
        /\bis-scrollable\b/,
      );
    });
  }

  test("the flight time of a filter or a selection moves no button at 1024 x 620", async ({
    page,
  }) => {
    // The lowest window with the flight time over the buttons
    await page.setViewportSize({ width: 1024, height: 620 });
    await page.locator("#altitude-btn").click();
    await expect(page.locator("#altitude-legend")).toBeVisible();
    const label = page.locator(".flight-overview .overview-label");
    const stats = page.locator("#stats-btn");
    const top = (await stats.boundingBox())!.y;
    const expectInPlace = async (text: RegExp) => {
      await expect(label).toHaveText(text, { useInnerText: true });
      expect((await stats.boundingBox())!.y).toBe(top);
      expect(
        await label.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
      await expect(page.locator("#left-buttons")).not.toHaveClass(
        /\bis-scrollable\b/,
      );
    };

    // The filter on the same screen names the aircraft
    await page.locator("#aircraft-select").selectOption({ index: 1 });
    await expectInPlace(/^flight time \d{4}$/i);
    await page.locator("#year-select").selectOption("all");
    await expectInPlace(/^flight time, all years$/i);
    await page.locator("#aircraft-select").selectOption("all");
    await selectPathForReplay(page);
    await expectInPlace(/^flight time, selected$/i);
  });

  test("the filter and the flight time show their words in full in a wide window @desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("#year-select").selectOption("all");
    await page.locator("#aircraft-select").selectOption({ index: 1 });
    await expect(page.locator(".flight-overview .overview-label")).toHaveText(
      /all years · /i,
    );
    const room = await page.evaluate(() => {
      const range = document.createRange();
      const right = (selector: string): number => {
        range.selectNodeContents(document.querySelector(selector)!);
        return range.getBoundingClientRect().right;
      };
      const select = document.querySelector<HTMLSelectElement>("#year-select")!;
      const text = document.createElement("span");
      text.style.cssText = "position: absolute; white-space: nowrap";
      text.style.font = getComputedStyle(select).font;
      text.textContent = select.selectedOptions[0]!.text;
      document.body.append(text);
      const width = text.getBoundingClientRect().width;
      text.remove();
      const style = getComputedStyle(select);
      const box =
        select.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      range.selectNodeContents(document.querySelector("#stats-btn")!);
      return {
        year: box - width,
        label:
          range.getBoundingClientRect().left -
          right(".flight-overview .overview-label"),
      };
    });
    expect(room.year).toBeGreaterThanOrEqual(0);
    expect(room.label).toBeGreaterThan(0);
  });

  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    test(`the airport popup stays clear of the left column as the statistics open (${reducedMotion})`, async ({
      page,
    }) => {
      // At the edge of the narrower map it hangs beside its airport; the pan
      // that brought it clear of the column hung it over the airport again,
      // half its width back under the column
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1440, height: 900 });
      const name = await busiestAirport(page);
      await centerOnAirport(page, name, 9);
      await page.evaluate(() => {
        window.mapApp!.map!.panBy([1440 / 2 - 300, 0], { animate: false });
      });
      await openAirportPopup(page, name);
      const popup = mapPopup(page);
      await expect(popup).toContainText(name);

      await page.locator("#stats-btn").click();
      const room = async (): Promise<number> => {
        const column = (await page.locator("#left-buttons").boundingBox())!;
        const box = (await popup.boundingBox())!;
        return box.x - column.x - column.width;
      };
      await expect(page.locator("#stats-rail")).toBeVisible();
      // At rest it keeps the room of its pan (POPUP_PAN_PADDING_PX)
      await expect.poll(room, { timeout: 15000 }).toBeGreaterThan(45);
      await expect
        .poll(() => page.evaluate(() => window.mapApp!.map!.isMoving()))
        .toBe(false);
      expect(await room()).toBeGreaterThan(45);
    });
  }

  test("the airport popup stays clear of the profile, whichever flight is picked in it", async ({
    page,
  }) => {
    // From the second pick on the map moved to the flight, and the popup with
    // it under the profile or off the window
    await page.setViewportSize({ width: 1280, height: 720 });
    const name = await busiestAirport(page);
    await openAirportPopup(page, name);
    const popup = mapPopup(page);
    const rows = popup.locator(".popup-flight");
    expect(await rows.count()).toBeGreaterThan(30);
    const profile = page.locator("#flight-profile");
    for (const row of [3, 17, 30, 5]) {
      await rows.nth(row).click();
      await expect(rows.nth(row)).toHaveAttribute("aria-pressed", "true");
      await expect(profile).toBeVisible();
      await expect
        .poll(
          async () => {
            const box = (await popup.boundingBox())!;
            const strip = (await profile.boundingBox())!;
            return box.y >= 0 && box.y + box.height <= strip.y;
          },
          { message: `row ${row}` },
        )
        .toBe(true);
    }
  });

  test("the airport popup waits for a flight of the camera as the statistics open", async ({
    page,
  }) => {
    // As the flight back from the hotspot tour, which the popup's pan ended
    // wherever it had come to
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1440, height: 900 });
    const name = await busiestAirport(page);
    await centerOnAirport(page, name, 9);
    await page.evaluate(() => {
      window.mapApp!.map!.panBy([1440 / 2 - 300, 0], { animate: false });
    });
    await openAirportPopup(page, name);
    const popup = mapPopup(page);
    await expect(popup).toContainText(name);
    const moving = () => page.evaluate(() => window.mapApp!.map!.isMoving());
    await expect.poll(moving).toBe(false);

    // Longer than the rail and the column slide, a few hundred ms each
    await page.evaluate(() => {
      window.mapApp!.map!.easeTo({ zoom: 8.5, bearing: 20, duration: 3000 });
      document.getElementById("stats-btn")!.click();
    });
    await expect(page.locator("#stats-rail")).toBeVisible();
    await expect.poll(moving, { timeout: 15000 }).toBe(false);
    const { zoom, bearing } = await page.evaluate(() => {
      const map = window.mapApp!.map!;
      return { zoom: map.getZoom(), bearing: map.getBearing() };
    });
    expect(zoom).toBeCloseTo(8.5, 5);
    expect(bearing).toBeCloseTo(20, 5);

    // And only then goes clear of the column
    await expect
      .poll(
        async () => {
          const column = (await page.locator("#left-buttons").boundingBox())!;
          const box = (await popup.boundingBox())!;
          return box.x - column.x - column.width;
        },
        { timeout: 15000 },
      )
      .toBeGreaterThan(45);
  });

  test("stats panel shows flight statistics with expected fields", async ({
    page,
  }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    await expect(page.locator("#stats-rail-title")).toHaveText("Statistics");
    // The count decides the plural, so match the shape rather than a literal,
    // grouped by thousands as the rail writes it. Matched on the element: the
    // panel's text runs straight on into the build line below it.
    await expect(panel.locator(".stats-footer")).toHaveText(
      /^\d{1,3}(,\d{3})* data points?$/,
    );
    // The commit is left out where the build could not tell which one it was
    await expect(panel.locator(".stats-build")).toHaveText(
      /^Built \d{1,2} [A-Z][a-z]{2} \d{4}( from [0-9a-f]{7})?$/,
    );
    await expect(panel).toContainText("Flights");
    await expect(panel).toContainText("Distance");
    await expect(panel).toContainText("nm");
  });

  test("stats panel counts the landings", async ({ page }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    // The build reads them from the logs, which all have timestamps
    await expect(panel).toContainText("Full-stop landings");
    await expect(panel).toContainText("Touch-and-goes");
    await expect(panel).toContainText("Go-arounds and low passes");
  });

  test("stats panel shows airports and aircraft", async ({ page }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    await expect(panel).toContainText("Airports");
    await expect(panel).toContainText("Aircraft");
    await expect(panel).toContainText(/\d+ flights?/);
  });

  test("stats update for selected path", async ({ page }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    const globalText = await panel.textContent();

    await selectPathForReplay(page);

    await expect(page.locator("#stats-rail-title")).toContainText(
      "Statistics of the selection",
    );
    // Exactly one path is selected, and the readout counts it in words
    await expect(panel).toContainText(/1 selected flights?/);
    expect(await panel.textContent()).not.toBe(globalText);
  });

  test("stats revert to global after deselecting all paths", async ({
    page,
  }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    await waitForStatsContent(page);

    const pathId = await selectPathForReplay(page);
    const title = page.locator("#stats-rail-title");
    await expect(title).toContainText("Statistics of the selection");

    await togglePathSelection(page, pathId, 0);

    await expect(title).toHaveText("Statistics");
  });

  test("year filter updates stats panel content", async ({ page }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    const yearSelect = page.locator("#year-select");
    await yearSelect.selectOption("all");
    await waitForYearFilter(page, "all");
    const allText = await panel.textContent();

    const year = (await knownYears(page))[0]!;
    await yearSelect.selectOption(year);
    await waitForYearFilter(page, year);

    await expect.poll(() => panel.textContent()).not.toBe(allText);
  });

  test("aircraft filter updates stats and can be reset", async ({ page }) => {
    await page.locator("#stats-btn").click();
    // Its figures, not the loading line of the first opening
    const panel = await waitForStatsContent(page);

    const allText = await panel.textContent();

    const aircraftSelect = page.locator("#aircraft-select");
    const options = aircraftSelect.locator("option");
    expect(await options.count()).toBeGreaterThanOrEqual(2);

    const aircraftOption = (await options.nth(1).getAttribute("value"))!;
    await aircraftSelect.selectOption(aircraftOption);
    await waitForAircraftFilter(page, aircraftOption);

    await expect.poll(() => panel.textContent()).not.toBe(allText);
    await expect(panel).toContainText(aircraftOption);

    await aircraftSelect.selectOption("all");
    await waitForAircraftFilter(page, "all");
    await expect(page.locator("#stats-rail-title")).toHaveText("Statistics");
    await expect.poll(() => panel.textContent()).toBe(allText);
  });

  test("year filter updates aircraft filter options", async ({ page }) => {
    const aircraftSelect = page.locator("#aircraft-select");
    const yearSelect = page.locator("#year-select");

    await yearSelect.selectOption("all");
    await waitForYearFilter(page, "all");
    const allYearsOptions = await aircraftSelect.locator("option").count();

    const year = (await knownYears(page))[0]!;
    await yearSelect.selectOption(year);
    await waitForYearFilter(page, year);

    const registrations = await page.evaluate(
      () =>
        new Set(
          window.mapApp!.currentData!.path_info.map(
            (p) => p.aircraft_registration,
          ),
        ).size,
    );
    // "all" plus one option per aircraft flown in that year
    await expect(aircraftSelect.locator("option")).toHaveCount(
      registrations + 1,
    );
    expect(registrations + 1).toBeLessThanOrEqual(allYearsOptions);
  });
});

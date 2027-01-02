import { test, expect, type Page } from "./fixtures";
import {
  findSegmentFarFromAirports,
  firstPathId,
  gotoApp,
  readSavedState,
  selectionParams,
  selectFlightsForReplay,
  selectPathForReplay,
  setAircraftFilter,
  toggleLayer,
  togglePathSelection,
  toggleStatsPanel,
  waitForAircraftFilter,
  toastMessage,
  waitForAppReady,
  waitForPathData,
} from "./helpers";
import {
  PATH_POLL,
  airportMarkerCenter,
  centerOnAirport,
  focusAirportMarker,
  heatmapOnMap,
  heatmapOpacity,
  pathCount,
  pathWeights,
  segmentDetails,
  selectionHighlightOnMap,
  setZoom,
  busiestAirport,
  mapPopupContent,
  openAirportPopup,
} from "./map";

/** Select a path and return the share mode button locator */
async function selectPathAndGetIsolateBtn(page: Page) {
  const pathId = await firstPathId(page);
  await togglePathSelection(page, pathId, 1);
  return { pathId, isolateBtn: page.locator("#isolate-btn") };
}

function selectedCount(page: Page): Promise<number> {
  return page.evaluate(() => window.mapApp!.selectedPathIds.size);
}

/** The first airport the app files paths under, with those paths */
function firstAirportWithPaths(
  page: Page,
): Promise<{ name: string; pathIds: number[] } | null> {
  return page.evaluate(() => {
    const app = window.mapApp!;
    const name = Object.keys(app.airportToPaths)[0];
    if (!name || !app.airportMarkers[name]) return null;
    return {
      name,
      pathIds: [...app.airportToPaths[name]!].sort((a, b) => a - b),
    };
  });
}

test.describe("Path Selection", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test("selecting a path updates selectedPathIds", async ({ page }) => {
    const pathId = await firstPathId(page);
    await togglePathSelection(page, pathId, 1);

    const hasPath = await page.evaluate(
      (id) => window.mapApp!.selectedPathIds.has(id),
      pathId,
    );
    expect(hasPath).toBe(true);
    expect(await selectedCount(page)).toBe(1);
  });

  test("deselecting a path removes it from selectedPathIds", async ({
    page,
  }) => {
    const pathId = await firstPathId(page);
    await togglePathSelection(page, pathId, 1);
    await togglePathSelection(page, pathId, 0);

    expect(await selectedCount(page)).toBe(0);
  });

  test("selecting a path marks the replay button available", async ({
    page,
  }) => {
    const replayBtn = page.locator("#replay-btn");
    await expect(replayBtn).toHaveAttribute(
      "title",
      "Pick flights with timing data to replay, under Flights in the statistics",
    );

    await selectPathForReplay(page);

    await expect(replayBtn).toBeEnabled();
    await expect(replayBtn).toHaveAttribute("title", "Replay selected flights");
    await expect(replayBtn).toHaveCSS("opacity", "1");
  });

  test("selecting two flights replays them one after another", async ({
    page,
  }) => {
    await selectFlightsForReplay(page, 2);

    const replayBtn = page.locator("#replay-btn");
    await expect(replayBtn).toHaveAttribute("title", "Replay selected flights");
    await expect(replayBtn).toHaveCSS("opacity", "1");

    await replayBtn.click();
    // The panel of the replay of one flight, its time naming the flight
    const panel = page.locator("#replay-controls");
    await expect(panel).toBeVisible({ timeout: 15000 });
    await expect(page.locator("#replay-time-display")).toHaveText(
      /^1 of 2, .+ → .+: \d+:\d{2}(:\d{2})? in$/,
    );
    await expect(page.locator("#replay-slider")).toHaveAttribute(
      "aria-valuetext",
      /^1 of 2, /,
    );
    await expect(page.locator("#replay-all-controls")).toHaveCount(0);
    await expect(replayBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#replay-all-btn")).toBeDisabled();

    // At the end of the first flight's part of the timeline the second
    // starts, named as it
    await page.evaluate(() => {
      const state = window.mapApp!.replayState;
      const second = state.smoothed!.legs[1]!;
      window.mapApp!.replayManager!.seekReplay(String(second.start + 1));
    });
    await expect(page.locator("#replay-time-display")).toHaveText(
      /^2 of 2, .+ → .+: (0:0)?0:01 in$/,
    );

    // Replay closes it again
    await replayBtn.click();
    await expect(panel).toBeHidden();
    await expect(replayBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#replay-all-btn")).toBeEnabled();
  });

  /** The selection chip overlaps neither the rail nor a column's group */
  async function expectChipClear(page: Page, label: string): Promise<void> {
    const chip = page.locator("#selection-chip");
    await expect(chip).toBeVisible();
    // All in one go: a call for each took the slow runner past the timeout
    const { compared, over } = await chip.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const near = [
        ...document.querySelectorAll(
          "#stats-rail, #left-buttons .control-group, #right-buttons .control-group",
        ),
      ].filter((other) => other.checkVisibility({ visibilityProperty: true }));
      return {
        compared: near.length,
        over: near
          .filter((other) => {
            const r = other.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.height > 0 &&
              box.left < r.right &&
              r.left < box.right &&
              box.top < r.bottom &&
              r.top < box.bottom
            );
          })
          .map((other) => other.outerHTML.slice(0, 80)),
      };
    });
    expect(compared, label).toBeGreaterThan(0);
    expect(over, label).toEqual([]);
  }

  /** Share three flights and hide one with the filter: the longest count */
  async function shareWithOneHidden(page: Page): Promise<void> {
    const aircraft = await page.evaluate(() => {
      const app = window.mapApp!;
      const byAircraft = new Map<string, number[]>();
      for (const path of app.fullPathInfo!) {
        const registration = path.aircraft_registration;
        if (!registration) continue;
        byAircraft.set(registration, [
          ...(byAircraft.get(registration) ?? []),
          path.id,
        ]);
      }
      const fleet = [...byAircraft].sort((a, b) => b[1].length - a[1].length);
      const [busiest, other] = fleet;
      for (const pathId of [...busiest![1].slice(0, 2), other![1][0]!]) {
        app.pathSelection.togglePathSelection(pathId);
      }
      return busiest![0];
    });
    await page.locator("#selection-share-btn").click();
    await setAircraftFilter(page, aircraft);
    await waitForAircraftFilter(page, aircraft);
    await expect(page.locator("#selection-chip-count")).toHaveText(
      "Sharing 3 flights, 1 hidden by the filter",
    );
  }

  /** The count of the selection chip is not cut short with an ellipsis */
  async function expectCountInFull(page: Page): Promise<void> {
    await expect
      .poll(() =>
        page
          .locator("#selection-chip-count")
          .evaluate((count) => count.scrollWidth - count.clientWidth),
      )
      .toBeLessThanOrEqual(0);
  }

  for (const [width, rail] of [
    [1320, true],
    [1280, true],
    [1024, true],
    [1080, true],
    [1054, true],
    [960, true],
    [768, true],
    // The wide layout, which a selection keeps: the chip stands between
    // the search box and the filters
    [1320, false],
    [1050, false],
  ] as const) {
    test(`${rail ? "beside the statistics " : ""}the selection chip stands clear of the columns at ${width} px`, async ({
      page,
    }) => {
      // The rail pushes the left column to the right, and the chip,
      // centred on the window, ran over its top group up to 1280 px
      await page.setViewportSize({ width, height: 768 });
      if (rail) await toggleStatsPanel(page);
      await selectPathForReplay(page);
      await expectChipClear(page, "a flight selected");

      // Its longest text: share mode with a flight the filter hides, which
      // ran over the filters at 1054 px, and below 900 px
      await page.locator("#selection-clear-btn").click();
      await shareWithOneHidden(page);
      await expectChipClear(page, "three flights shared, one hidden");
      await expectCountInFull(page);

      // Under the filters the count wraps before the right column's icons,
      // however long it is; between the columns it is cut short
      if (width < 1080) {
        await page.locator("#selection-chip-count").evaluate((count) => {
          count.textContent = "12345 flights, 12345 not in 2024";
        });
        await expectChipClear(page, "a count too long for the map");
        if (rail) await expectCountInFull(page);
      }
    });
  }

  /** Select a flight between two airports that have long names and no codes */
  async function selectLongRoute(page: Page): Promise<void> {
    await waitForPathData(page);
    const pathId = await page.evaluate(() => {
      const path = window.mapApp!.fullPathInfo![0]!;
      path.start_airport = "Bad Neuenahr-Ahrweiler";
      path.end_airport = "Langenlonsheim";
      return path.id;
    });
    await togglePathSelection(page, pathId, 1);
    await expect(page.locator("#selection-chip-count")).toContainText(
      "Bad Neuenahr-Ahrweiler → Langenlonsheim",
    );
  }

  /** The chip of the selection stays off the columns, shared or not */
  async function expectChipClearAt(
    page: Page,
    widths: readonly number[],
  ): Promise<void> {
    for (const mode of ["selected", "shared"]) {
      if (mode === "shared") await page.locator("#selection-share-btn").click();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 768 });
        await expectChipClear(page, `a long route ${mode} at ${width} px`);
      }
    }
  }

  // It is as long as the names are where an airport has no code: a cap in
  // characters alone let the chip run over the groups of both columns
  test("beside the statistics the chip of a long route stands clear of the columns", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 768 });
    await toggleStatsPanel(page);
    await selectLongRoute(page);
    await expectChipClearAt(
      page,
      [1440, 1366, 1320, 1280, 1100, 1080, 1054, 768],
    );
  });

  test("the chip of a long route stands clear of the columns of a narrow window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await selectLongRoute(page);
    await expectChipClearAt(page, [1024, 820, 768]);
  });

  test.describe("With a finger", () => {
    test.use({ hasTouch: true });

    test("beside the statistics a route is named in full", async ({ page }) => {
      await page.setViewportSize({ width: 1180, height: 820 });
      await toggleStatsPanel(page);
      // Between the columns the wider buttons left less than its codes need
      await selectPathForReplay(page);
      for (const width of [1180, 1100, 1080, 1054, 1024]) {
        await page.setViewportSize({ width, height: 820 });
        await expectChipClear(page, `a route at ${width} px`);
        await expectCountInFull(page);
      }
    });

    // On its own: with the widths above it ran out of time on a slow runner
    test("beside the statistics the chip of a long route stands clear of the columns", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1180, height: 820 });
      await toggleStatsPanel(page);
      await selectLongRoute(page);
      await expectChipClearAt(page, [1366, 1180, 1100, 1080, 1054]);
    });

    for (const width of [768, 834, 1054]) {
      test(`beside the statistics the shared flights are counted in full at ${width} px`, async ({
        page,
      }) => {
        // Four 44 px buttons left the count "3 f…" at 768 px and "3 flights,
        // 1 …" up to 834 px, and ran over the filters at 1054 px
        await page.setViewportSize({ width, height: 1024 });
        await toggleStatsPanel(page);
        await shareWithOneHidden(page);

        await expectChipClear(page, "three flights shared, one hidden");
        await expectCountInFull(page);
        // The chip gives up its Replay for that; the column's is there
        await expect(page.locator("#selection-replay-btn")).toBeHidden();
        await expect(page.locator("#replay-btn")).toBeVisible();
      });
    }
  });

  test("the chip replays the selection, not every flight", async ({ page }) => {
    // The one button with the word stood below the selection's figures and
    // played every flight of the filter
    await selectPathForReplay(page);
    const chipReplay = page.locator("#selection-replay-btn");
    await expect(chipReplay).toBeVisible();
    await expect(chipReplay).toHaveText("Replay");

    await chipReplay.click();

    await expect(page.locator("#replay-controls")).toBeVisible();
    await expect(page.locator("#replay-all-controls")).toBeHidden();
    await expect(chipReplay).toBeHidden();
  });

  test("deselecting all paths marks the replay button unavailable", async ({
    page,
  }) => {
    const pathId = await selectPathForReplay(page);
    await expect(page.locator("#replay-btn")).toHaveAttribute(
      "title",
      "Replay selected flights",
    );

    await togglePathSelection(page, pathId, 0);

    await expect(page.locator("#replay-btn")).toHaveAttribute(
      "title",
      "Pick flights with timing data to replay, under Flights in the statistics",
    );
  });

  test("clicking a path on the map selects it", async ({ page }) => {
    await waitForPathData(page);

    const pos = await findSegmentFarFromAirports(page, {
      includePathId: true,
    });
    expect(pos).not.toBeNull();

    await page.locator("#map").click({
      position: { x: pos!.x, y: pos!.y },
    });
    await page.waitForFunction(
      () => window.mapApp!.selectedPathIds.size === 1,
      undefined,
      { timeout: 15000 },
    );

    const hasPath = await page.evaluate(
      (id) => window.mapApp!.selectedPathIds.has(id!),
      pos!.pathId,
    );
    expect(hasPath).toBe(true);
  });

  test("clicking empty map area keeps the selection", async ({ page }) => {
    await selectPathForReplay(page);
    expect(await selectedCount(page)).toBe(1);

    // Zoom out so the bottom-left corner of the map shows open sea
    await setZoom(page, 3);

    // A click the map hears of, not one a panel over it takes
    await page.evaluate(() =>
      window.mapApp!.map!.once("click", () =>
        document.body.setAttribute("data-map-clicked", ""),
      ),
    );
    const mapBox = (await page.locator("#map").boundingBox())!;
    await page.mouse.click(mapBox.x + 10, mapBox.y + mapBox.height - 10);
    await expect(page.locator("body")).toHaveAttribute("data-map-clicked");
    // Past the frame the click is handled in
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );

    // A click that missed a flight threw the selection away; Clear clears
    expect(await selectedCount(page)).toBe(1);
  });

  test("clicking the map over the heat alone keeps the selection", async ({
    page,
  }) => {
    await selectPathForReplay(page);
    // No flight can be clicked there, so no click is one beside every
    // flight: the chip's Clear is the way
    await toggleLayer(page, "altitude");
    await setZoom(page, 3);

    // A click the map hears of, not one a panel over it takes
    await page.evaluate(() =>
      window.mapApp!.map!.once("click", () =>
        document.body.setAttribute("data-map-clicked", ""),
      ),
    );
    const mapBox = (await page.locator("#map").boundingBox())!;
    await page.mouse.click(mapBox.x + 10, mapBox.y + mapBox.height - 10);
    await expect(page.locator("body")).toHaveAttribute("data-map-clicked");
    // Past the frame the click is handled in
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );

    expect(await selectedCount(page)).toBe(1);
  });

  test("clicking a flight over the heat alone says how flights are picked", async ({
    page,
  }) => {
    const pos = (await findSegmentFarFromAirports(page))!;
    const hint = toastMessage(page, "Turn on Altitude to pick flights");
    // The hint comes with the extras bundle, once the page had a moment
    await expect(async () => {
      await page.locator("#map").click({ position: { x: pos.x, y: pos.y } });
      await expect(hint).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 15000 });
    expect(await selectedCount(page)).toBe(0);
  });

  test("clicking airport marker selects associated paths", async ({ page }) => {
    await waitForPathData(page);

    // Pick an airport, centre the map on its marker and note which paths
    // the app files under it, so the click can be checked against them
    const airport = await firstAirportWithPaths(page);
    expect(airport).not.toBeNull();
    expect(airport!.pathIds.length).toBeGreaterThan(0);
    await centerOnAirport(page, airport!.name, 12);

    const marker = await airportMarkerCenter(page, airport!.name);
    await page.mouse.click(marker.x, marker.y);

    await expect
      .poll(() =>
        page.evaluate(() =>
          [...window.mapApp!.selectedPathIds].sort((a, b) => a - b),
        ),
      )
      .toEqual(airport!.pathIds);
  });

  test("an airport's flights are drawn over the dimmed heatmap until a colour layer does", async ({
    page,
  }) => {
    // Heatmap and airports only, as the page opens
    await page.waitForFunction(
      () => (window.mapApp?.fullPathInfo?.length ?? 0) > 0,
      undefined,
      { timeout: 15000 },
    );
    expect(await heatmapOnMap(page)).toBe(true);
    expect(await selectionHighlightOnMap(page)).toEqual({
      shown: false,
      lines: 0,
    });
    expect(await heatmapOpacity(page)).toBe(1);

    const airport = await firstAirportWithPaths(page);
    expect(airport).not.toBeNull();
    await centerOnAirport(page, airport!.name, 12);
    const marker = await airportMarkerCenter(page, airport!.name);
    await page.mouse.click(marker.x, marker.y);
    await expect.poll(() => selectedCount(page)).toBe(airport!.pathIds.length);

    await expect
      .poll(async () => (await selectionHighlightOnMap(page)).shown)
      .toBe(true);
    expect((await selectionHighlightOnMap(page)).lines).toBeGreaterThanOrEqual(
      airport!.pathIds.length,
    );
    await expect.poll(() => heatmapOpacity(page)).toBeLessThan(1);

    // The colour layer draws the selection itself
    await toggleLayer(page, "altitude");
    await expect
      .poll(async () => (await selectionHighlightOnMap(page)).shown)
      .toBe(false);

    // Back without it, and with the selection cleared the heatmap is whole
    await toggleLayer(page, "altitude");
    await expect
      .poll(async () => (await selectionHighlightOnMap(page)).shown)
      .toBe(true);
    await page.locator("#selection-clear-btn").click();
    await expect
      .poll(() => selectionHighlightOnMap(page))
      .toEqual({
        shown: false,
        lines: 0,
      });
    await expect.poll(() => heatmapOpacity(page)).toBe(1);
  });

  test("Enter on a focused airport marker selects its paths", async ({
    page,
  }) => {
    await waitForPathData(page);

    const airport = await firstAirportWithPaths(page);
    expect(airport).not.toBeNull();
    expect(airport!.pathIds.length).toBeGreaterThan(0);
    await centerOnAirport(page, airport!.name, 12);
    await focusAirportMarker(page, airport!.name);

    // Under Leaflet, which reported Enter as a keypress rather than a
    // click, the popup opened but nothing was selected
    await page.keyboard.press("Enter");

    await expect
      .poll(() =>
        page.evaluate(() =>
          [...window.mapApp!.selectedPathIds].sort((a, b) => a - b),
        ),
      )
      .toEqual(airport!.pathIds);
  });

  test("clicking a path shows its altitude data and selects it", async ({
    page,
  }) => {
    await waitForPathData(page);

    const pos = await findSegmentFarFromAirports(page);
    expect(pos).not.toBeNull();

    await page.locator("#map").click({
      position: { x: pos!.x, y: pos!.y },
    });

    // Pointer devices get a sticky tooltip, touch devices a popup
    const details = segmentDetails(page).first();
    await expect(details).toBeVisible();
    await expect(details).toContainText(/Altitude/);
    await expect(details).toContainText(/ft/);
    // The colour reaches the metric through the CSSOM, since the CSP
    // blocks the style attribute it used to be written in
    const colored = details.locator(".popup-metric-colored").first();
    await expect
      .poll(() =>
        colored.evaluate((el) =>
          (el as HTMLElement).style.getPropertyValue("--metric-color"),
        ),
      )
      .toMatch(/^rgb/);
    await page.waitForFunction(
      () => window.mapApp!.selectedPathIds.size === 1,
      undefined,
      { timeout: 15000 },
    );

    // One popup at a time: an airport's takes the place of the flight's
    await openAirportPopup(page, await busiestAirport(page));
    await expect(mapPopupContent(page)).toHaveCount(1);
    await expect(
      mapPopupContent(page).locator(".popup-flight").first(),
    ).toBeVisible();
  });
});

test.describe("Share Mode", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test("share mode button is always visible but dimmed when no paths are selected", async ({
    page,
  }) => {
    // Scoped to its group of the columns: share mode is there for the link
    // beside it
    const isolateBtn = page.locator(
      '#left-buttons .control-group[aria-labelledby="tools-group-title"] #isolate-btn',
    );
    await expect(isolateBtn).toBeVisible();
    await expect(isolateBtn).toHaveCSS("opacity", "0.5");
    // Saying why it is dimmed, as the phone's sheet does
    await expect(isolateBtn).toHaveAttribute(
      "title",
      "Select flights to share",
    );
    await expect(isolateBtn.locator("svg.icon")).toHaveCount(1);
    await expect(isolateBtn.locator(".control-label")).toHaveText("Share mode");
  });

  test("pressing it with nothing selected opens the list to pick flights in", async ({
    page,
  }) => {
    // Dimmed, yet it takes a press; Playwright's click waits for enabled
    await page.locator("#isolate-btn").press("Enter");
    // Over the heat alone, no flight can be picked on the map
    await expect(
      toastMessage(page, "Select flights to share: tick one under Flights"),
    ).toBeVisible();
    await expect(
      page.locator("#flight-list-panel tbody tr").first(),
    ).toBeVisible();
  });

  test("share mode button becomes active when a path is selected", async ({
    page,
  }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);
    await expect(isolateBtn).toBeVisible();
    await expect(isolateBtn).toHaveCSS("opacity", "1");
  });

  test("clicking share mode button activates share mode", async ({ page }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);

    await isolateBtn.click();

    await expect(isolateBtn).toHaveCSS("opacity", "1");
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);
  });

  test("clicking share mode button again deactivates share mode", async ({
    page,
  }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);

    await isolateBtn.click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);

    await isolateBtn.click();
    await expect(isolateBtn).toHaveCSS("opacity", "1");
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(false);
  });

  test("clearing selection disables share mode", async ({ page }) => {
    const { pathId, isolateBtn } = await selectPathAndGetIsolateBtn(page);

    await isolateBtn.click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);

    await togglePathSelection(page, pathId, 0);

    expect(await page.evaluate(() => window.mapApp!.isolateSelection)).toBe(
      false,
    );
    await expect(isolateBtn).toHaveCSS("opacity", "0.5");
  });

  test("share mode persists in localStorage", async ({ page }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);
    await isolateBtn.click();

    await expect
      .poll(async () => (await readSavedState(page))["isolateSelection"])
      .toBe(true);

    await page.reload();
    await waitForAppReady(page);

    expect(await page.evaluate(() => window.mapApp!.isolateSelection)).toBe(
      true,
    );
  });

  test("share mode via URL parameter", async ({ page }) => {
    const pathId = await firstPathId(page);

    // 9th flag is isolateSelection
    await gotoApp(page, `/?v=100100001&${selectionParams(pathId)}`);

    expect(await page.evaluate(() => window.mapApp!.isolateSelection)).toBe(
      true,
    );
    await expect(page.locator("#isolate-btn")).toBeVisible();
    await expect(page.locator("#isolate-btn")).toHaveCSS("opacity", "1");
  });

  test("selected paths use normal weight in share mode", async ({ page }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);

    // Before share mode: the selected path is drawn with weight 6
    expect(await pathWeights(page, "altitude")).toContain(6);

    await isolateBtn.click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);

    // In share mode: only the selected path is visible with the normal weight
    await expect
      .poll(() => pathWeights(page, "altitude"), PATH_POLL)
      .not.toContain(6);
    const weightsInSolo = await pathWeights(page, "altitude");
    expect(weightsInSolo.length).toBeGreaterThan(0);
    for (const w of weightsInSolo) {
      expect(w).toBe(4);
    }

    await isolateBtn.click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(false);

    await expect
      .poll(() => pathWeights(page, "altitude"), PATH_POLL)
      .toContain(6);
  });

  test("share mode holds the selection: a click on a flight shows it, Remove and Exit act", async ({
    page,
  }) => {
    await waitForPathData(page);
    const pos = await findSegmentFarFromAirports(page, {
      includePathId: true,
    });
    expect(pos).not.toBeNull();
    await togglePathSelection(page, pos!.pathId!, 1);

    // Entered from the chip, which then offers the link and the way out
    await page.locator("#selection-share-btn").click();
    await expect(page.locator("#selection-chip-count")).toHaveText(
      /^Sharing .+ → /,
    );
    await expect(page.locator("#selection-link-btn")).toBeVisible();
    await expect(page.locator("#selection-clear-btn")).toBeHidden();

    // A click on the shared flight took it out of the selection, and it
    // vanished from the map; now it shows its values and a Remove. Share
    // mode framed the flight, so where it is drawn is asked again.
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);
    const shared = (await findSegmentFarFromAirports(page))!;
    await page.mouse.click(shared.x, shared.y);
    const remove = page.locator(".segment-popup .segment-action");
    await expect(remove).toHaveText("Remove flight");
    expect(await selectedCount(page)).toBe(1);

    // Exit leaves the mode and keeps the flight
    await page.locator("#selection-exit-btn").click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(false);
    expect(await selectedCount(page)).toBe(1);
    await expect(page.locator("#selection-chip-count")).toHaveText(
      /^.+ → .+ selected$/,
    );
  });

  test("share mode hides unselected paths from altitude layer", async ({
    page,
  }) => {
    const { isolateBtn } = await selectPathAndGetIsolateBtn(page);

    const totalBefore = await pathCount(page, "altitude");

    await isolateBtn.click();
    await expect
      .poll(() => page.evaluate(() => window.mapApp!.isolateSelection))
      .toBe(true);

    await expect
      .poll(() => pathCount(page, "altitude"), PATH_POLL)
      .toBeLessThan(totalBefore);
    expect(await pathCount(page, "altitude")).toBeGreaterThan(0);
  });
});

test("a click on a flight over the heatmap alone offers the Altitude layer", async ({
  page,
}) => {
  await gotoApp(page);
  const pos = (await findSegmentFarFromAirports(page))!;
  // Said by the extras bundle, which the page fetches once it has a moment
  await expect(async () => {
    await page.locator("#map").click({ position: { x: pos.x, y: pos.y } });
    await expect(toastMessage(page, "Turn on Altitude")).toBeVisible({
      timeout: 1000,
    });
  }).toPass();

  await page
    .getByRole("button", { name: "Altitude", exact: true })
    .last()
    .click();

  await expect(toastMessage(page, "Turn on Altitude")).toHaveCount(0);
  expect(await page.evaluate(() => window.mapApp!.altitudeVisible)).toBe(true);
});

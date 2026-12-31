import { readFile } from "node:fs/promises";
import { test, expect, HEAVY, type Locator, type Page } from "./fixtures";
import {
  expectNoA11yViolations,
  findSegmentFarFromAirports,
  gotoApp,
  knownYears,
  openWrapped,
  readSavedState,
  settleAnimations,
  toastMessage,
  toggleStatsPanel,
  togglePathSelection,
  waitForAircraftFilter,
  waitForAppReady,
  waitForWrappedMap,
  waitForYearFilter,
} from "./helpers";
import {
  containerPoint,
  getCenter,
  getZoom,
  heatmapOnMap,
  mapMarkers,
  mapPopup,
  segmentDetails,
  selectionHighlightOnMap,
  setView,
  waitForMapReady,
  wheelZoomIn,
} from "./map";
import { unpackShareToken } from "../../flown/frontend/state/shareToken";
import { SHARE_TOKEN_PARAM } from "../../flown/frontend/state/urlState";

/** Fail loudly if the cards no longer overflow, rather than time out */
async function expectScrollable(column: Locator): Promise<void> {
  const overflow = await column.evaluate(
    (el) => el.scrollHeight - el.clientHeight,
  );
  expect(overflow, "the cards column has nothing to scroll").toBeGreaterThan(0);
}

test.describe("Wrapped and Export", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test("wrapped button opens wrapped modal", async ({ page }) => {
    const wrappedModal = page.locator("#wrapped-modal");
    await expect(wrappedModal).toBeHidden();

    await openWrapped(page);
    await expect(wrappedModal).toHaveAttribute("role", "dialog");
    await expect(wrappedModal).toHaveAttribute("aria-modal", "true");
    await expect(page.locator("#wrapped-content")).toBeVisible();
  });

  // The mobile project does not run this file: below the breakpoint the
  // cards stack above the map and the dialog scrolls as one column, which
  // mobile.spec.ts covers
  test("the map stays put while the cards scroll", async ({ page }) => {
    await openWrapped(page);
    const column = page.locator("#wrapped-cards-column");
    const map = page.locator("#wrapped-map-container");
    await expect(map).toBeVisible();

    await settleAnimations(map);
    await expectScrollable(column);

    const before = await map.boundingBox();
    await column.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect
      .poll(() => column.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    const after = await map.boundingBox();

    // Scrolling the row itself used to take the map with it and leave most
    // of the dialog empty for every card after the first
    expect(after?.y).toBe(before?.y);
    await expect(map).toBeInViewport();
  });

  test("the overview map of the dialog still zooms", async ({ page }) => {
    const modal = await openWrapped(page);
    await expect(modal.locator("#wrapped-map-container #map")).toBeVisible();
    await waitForWrappedMap(page);
    await waitForMapReady(page);
    const before = await getZoom(page);

    // The markers are inert while the dialog is open; the map itself must
    // not be, or the overview could neither be panned nor zoomed
    await wheelZoomIn(page);

    await expect.poll(() => getZoom(page)).toBeGreaterThan(before);
  });

  test("a click on the overview map leaves the selection alone (regression)", async ({
    page,
  }) => {
    // Sets the altitude layer up and finds a flight that no marker covers
    const flight = await findSegmentFarFromAirports(page, {
      includePathId: true,
    });
    expect(flight).not.toBeNull();
    const selectedId = await page.evaluate(
      (other) => window.mapApp!.fullPathInfo!.find((p) => p.id !== other)!.id,
      flight!.pathId!,
    );
    await togglePathSelection(page, selectedId, 1);
    const selection = (): Promise<number[]> =>
      page.evaluate(() => [...window.mapApp!.selectedPathIds]);

    const modal = await openWrapped(page);
    await waitForWrappedMap(page);
    await waitForMapReady(page);

    // The overview takes gestures so it can be moved, and with them came
    // the clicks: one beside the flights cleared the selection behind the
    // dialog, one on a flight toggled it, and both were saved
    const map = page.locator("#wrapped-map-container #map");
    // Clear of the rounded corner, which belongs to the dialog
    await map.click({ position: { x: 40, y: 40 } });
    const at = await containerPoint(page, [
      flight!.coord[0]!,
      flight!.coord[1]!,
    ]);
    await map.click({ position: at });
    await map.hover({ position: at });
    // The hover answers in the next frame
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );

    expect(await selection()).toEqual([selectedId]);
    // Neither the values of a tapped flight nor a hover tooltip: the first
    // has a close button that would be a tab stop outside the dialog
    await expect(mapPopup(page)).toHaveCount(0);
    await expect(segmentDetails(page)).toHaveCount(0);

    await modal.locator(".close-btn").click();
    await expect(modal).toBeHidden();
    // The close is saved; what it writes is the selection of before
    await expect
      .poll(async () => (await readSavedState(page))["wrappedVisible"])
      .toBe(false);
    expect((await readSavedState(page))["selectedPathIds"]).toEqual([
      selectedId,
    ]);
    expect(await selection()).toEqual([selectedId]);
  });

  test("the overview shows every flight of the cards in share mode, the heat off too (regression)", async ({
    page,
  }) => {
    const id = await page.evaluate(() => window.mapApp!.fullPathInfo![0]!.id);
    await togglePathSelection(page, id, 1);
    const chosen = () =>
      page.evaluate(() => {
        const app = window.mapApp!;
        return [
          [...app.selectedPathIds],
          app.isolateSelection,
          app.heatmapVisible,
        ];
      });
    /** How many airports the map shows */
    const airports = () => mapMarkers(page).filter({ visible: true }).count();
    const all = await airports();
    await page.evaluate(() => {
      window.mapApp!.isolateSelection = true;
      window.mapApp!.heatmapVisible = false;
    });
    await expect.poll(airports).toBeLessThan(all);
    expect(await heatmapOnMap(page)).toBe(false);

    // One line beside the figures of the whole year, or an empty map
    await openWrapped(page);
    await waitForWrappedMap(page);
    expect(await heatmapOnMap(page)).toBe(true);
    expect((await selectionHighlightOnMap(page)).shown).toBe(false);
    await expect.poll(airports).toBe(all);
    expect(await chosen()).toEqual([[id], true, false]);

    await page.keyboard.press("Escape");
    await expect(page.locator("#wrapped-modal")).toBeHidden();
    expect(await heatmapOnMap(page)).toBe(false);
    expect(await chosen()).toEqual([[id], true, false]);
  });

  test("reopening starts at the top of the cards", async ({ page }) => {
    const modal = page.locator("#wrapped-modal");
    const column = page.locator("#wrapped-cards-column");

    await openWrapped(page);
    await expectScrollable(column);
    await column.evaluate((el) => el.scrollTo(0, 900));
    await expect
      .poll(() => column.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);

    await modal.locator(".close-btn").click();
    await expect(modal).toBeHidden();
    await openWrapped(page);

    // The column keeps its position between openings, so without a reset
    // Wrapped reopens halfway down a card instead of on the title
    await expect.poll(() => column.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test("wrapped modal closes via close button", async ({ page }) => {
    const wrappedModal = page.locator("#wrapped-modal");

    await openWrapped(page);

    await wrappedModal.locator(".close-btn").click();
    await expect(wrappedModal).toBeHidden();
  });

  test("wrapped modal traps focus and returns it on close", async ({
    page,
  }) => {
    const wrappedBtn = page.locator("#wrapped-btn");
    await wrappedBtn.focus();
    await wrappedBtn.press("Enter");

    const wrappedModal = page.locator("#wrapped-modal");
    await expect(wrappedModal).toBeVisible();
    await expect(wrappedModal.locator(".close-btn")).toBeFocused();
    await expect(page.locator("#left-buttons")).toHaveAttribute("inert", "");
    await expect(page.locator("#right-buttons")).toHaveAttribute("inert", "");
    await expect(page.locator("#github-footer")).toHaveAttribute("inert", "");

    await page.keyboard.press("Escape");

    await expect(wrappedModal).toBeHidden();
    await expect(page.locator("#left-buttons")).not.toHaveAttribute(
      "inert",
      "",
    );
    await expect(wrappedBtn).toBeFocused();
  });

  test("wrapped modal shows content sections", async ({ page }) => {
    await openWrapped(page);

    await expect(page.locator("#wrapped-card-stats")).toBeVisible();
    await expect(page.locator("#wrapped-title")).toBeVisible();
    await expect(page.locator("#wrapped-year")).toBeVisible();
    await expect(page.locator("#wrapped-stats")).toBeAttached();
  });

  test("wrapped modal shows all content cards", async ({ page }) => {
    await openWrapped(page);

    await expect(page.locator("#wrapped-card-stats")).toBeVisible();
    await expect(page.locator("#wrapped-card-facts")).toBeVisible();
    await expect(page.locator("#wrapped-card-fleet")).toBeVisible();
    await expect(page.locator("#wrapped-card-airports")).toBeVisible();
  });

  test("wrapped destinations are grouped by country", async ({ page }) => {
    await openWrapped(page);

    const airportsCard = page.locator("#wrapped-card-airports");
    await expect(airportsCard).toBeVisible();

    const countryGroups = airportsCard.locator(".country-group");
    expect(await countryGroups.count()).toBeGreaterThanOrEqual(1);

    const firstTitle = airportsCard.locator(".country-group-title").first();
    await expect(firstTitle).toBeVisible();
    await expect(firstTitle).not.toHaveText(/^\s*$/);
  });

  test("wrapped stats card contains flight data", async ({ page }) => {
    await openWrapped(page);

    const statsCard = page.locator("#wrapped-card-stats");
    await expect(statsCard).toContainText("Flights");
    await expect(statsCard).toContainText("Airports");
  });

  test("wrapped modal includes map container", async ({ page }) => {
    await openWrapped(page);

    await expect(page.locator("#wrapped-map-container #map")).toBeAttached();
  });

  test("wrapped modal close button is accessible", async ({ page }) => {
    const modal = await openWrapped(page);

    const closeBtn = modal.locator(".close-btn");
    await expect(closeBtn).toBeVisible();
    await expect(closeBtn).toHaveAttribute("aria-label", "Close Wrapped");
    await closeBtn.click();
    await expect(modal).toBeHidden();

    await openWrapped(page);
  });

  test("map returns to original position after closing wrapped", async ({
    page,
  }) => {
    await openWrapped(page);

    await page.locator("#wrapped-modal .close-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeHidden();

    const mapEl = page.locator("#map");
    await expect(mapEl).toBeVisible();
    await waitForMapReady(page);
    await expect(page.locator("#wrapped-map-container #map")).toHaveCount(0);
  });

  test("a reload with the dialog open keeps the user's view (regression)", async ({
    page,
  }) => {
    await setView(page, [48.1, 11.6], 13);
    const view = { center: await getCenter(page), zoom: await getZoom(page) };
    await expect
      .poll(async () => (await readSavedState(page))["zoom"])
      .toBe(view.zoom);

    await openWrapped(page);

    // The fitted overview is on the map, but the saved view is the user's:
    // saved as it was, a reload reopened the dialog over the overview and
    // closing it landed there
    await expect
      .poll(async () => (await readSavedState(page))["wrappedVisible"])
      .toBe(true);
    const saved = (await readSavedState(page)) as {
      center: { lat: number; lng: number };
      zoom: number;
    };
    expect(saved.zoom).toBe(view.zoom);
    // Close rather than equal: the view has to come back, not its last digits
    expect(saved.center.lat).toBeCloseTo(view.center.lat, 3);
    expect(saved.center.lng).toBeCloseTo(view.center.lng, 3);

    await page.reload();
    await waitForAppReady(page);
    const modal = page.locator("#wrapped-modal");
    await expect(modal).toBeVisible();
    await modal.locator(".close-btn").click();
    await expect(modal).toBeHidden();

    await expect.poll(() => getZoom(page)).toBe(view.zoom);
    const after = await getCenter(page);
    expect(after.lat).toBeCloseTo(view.center.lat, 3);
    expect(after.lng).toBeCloseTo(view.center.lng, 3);
  });

  test("wrapped panel updates when year filter changes", async ({ page }) => {
    const years = await knownYears(page);
    const yearSelect = page.locator("#year-select");
    await expect(yearSelect.locator("option")).toHaveCount(years.length + 1);

    const year = years[0]!;
    await yearSelect.selectOption(year);
    await waitForYearFilter(page, year);

    await openWrapped(page);

    await expect(page.locator("#wrapped-year")).toHaveText(year);
    await expect(page.locator("#wrapped-title")).toHaveText("Year in Flight");
  });

  test("wrapped panel updates when aircraft filter changes", async ({
    page,
  }) => {
    const aircraftSelect = page.locator("#aircraft-select");
    const options = aircraftSelect.locator("option");
    expect(await options.count()).toBeGreaterThanOrEqual(2);
    const aircraftOption = (await options.nth(1).getAttribute("value"))!;

    await openWrapped(page);

    const allStatsText = await page.locator("#wrapped-stats").textContent();
    await page.locator("#wrapped-modal .close-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeHidden();

    await aircraftSelect.selectOption(aircraftOption);
    await waitForAircraftFilter(page, aircraftOption);

    await openWrapped(page);

    await expect(page.locator("#wrapped-stats")).not.toHaveText(allStatsText!);
    await expect(page.locator("#wrapped-aircraft-fleet")).toContainText(
      aircraftOption,
    );
  });

  test("wrapped panel shows all years when year filter set to all", async ({
    page,
  }) => {
    await page.locator("#year-select").selectOption("all");
    await waitForYearFilter(page, "all");

    await openWrapped(page);

    await expect(page.locator("#wrapped-year")).toHaveText("All years");
    await expect(page.locator("#wrapped-title")).toHaveText("Flight History");
  });

  test("shows Wrapped as story pictures and saves them", async ({ page }) => {
    await openWrapped(page);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.locator("#wrapped-story").click();

    // Over the cards, which wait under it
    const view = page.locator("#wrapped-story-view");
    await expect(view).toBeVisible();
    await expect(page.locator("#wrapped-container")).toHaveAttribute(
      "inert",
      "",
    );
    // Drawn one after another, with the ground of the cover from the
    // servers of the imagery and the elevation: the pictures are done when
    // they can be handed over
    const save = page.locator("#wrapped-story-share");
    await expect(save).toBeEnabled({ timeout: 20000 });
    await expect(save).toHaveText("Save all");
    expect(requested.some((url) => url.includes("tiles.maps.eox.at"))).toBe(
      true,
    );
    expect(requested.some((url) => url.includes("/terrarium/"))).toBe(true);
    const slides = view.locator("img.story-slide");
    const sizes = await slides.evaluateAll((images) =>
      Promise.all(
        (images as HTMLImageElement[]).map(async (image) => {
          await image.decode();
          return [image.naturalWidth, image.naturalHeight, image.alt];
        }),
      ),
    );
    expect(sizes.length).toBeGreaterThanOrEqual(2);
    // The videos come after them, where the browser can encode one
    await expect(page.locator("#wrapped-story-count")).toHaveText(
      new RegExp(`^${sizes.length} slides(, \\d videos?)?$`),
    );
    for (const [index, [width, height, alt]] of sizes.entries()) {
      expect([width, height]).toEqual([1080, 1920]);
      expect(alt).toContain(`Slide ${index + 1} of ${sizes.length}: `);
    }

    await expectNoA11yViolations(page, "the story of Wrapped");

    // A desktop gets them as one archive
    const downloaded = page.waitForEvent("download");
    await save.click();
    const archive = await downloaded;
    expect(archive.suggestedFilename()).toMatch(/^flown_.*_story\.zip$/);
    const bytes = await readFile(await archive.path());
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from("PK\u0003\u0004"));
    expect(bytes.includes(Buffer.from("_story_01.jpg"))).toBe(true);
    await expect(toastMessage(page, "Story saved")).toBeVisible();

    // Escape leaves the story, not the dialog under it
    await page.keyboard.press("Escape");
    await expect(view).toBeHidden();
    await expect(page.locator("#wrapped-modal")).toBeVisible();
    await expect(page.locator("#wrapped-container")).not.toHaveAttribute(
      "inert",
    );
    await expect(page.locator("#wrapped-story")).toBeFocused();
  });

  test.describe("the videos of the story", HEAVY, () => {
    test("are drawn and encoded, one after the other", async ({ page }) => {
      test.slow();
      await openWrapped(page);
      const encodes = await page.evaluate(
        async () =>
          "VideoEncoder" in window &&
          (
            await VideoEncoder.isConfigSupported({
              codec: "avc1.640028",
              width: 1080,
              height: 1920,
              framerate: 30,
              bitrate: 12_000_000,
            })
          ).supported === true,
      );
      test.skip(!encodes, "this browser encodes no H.264");
      const broken: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") broken.push(message.text());
      });

      for (const index of [0, 1]) {
        await page.locator("#wrapped-story").click();
        await expect(page.locator("#wrapped-story-count")).toHaveText(
          /, 2 videos$/,
          { timeout: 20000 },
        );
        // A few frames of it: all of them take software WebGL minutes. That
        // it gets there says that the shaders compile, which no unit test
        // does
        const button = page.locator(".story-film button").nth(index);
        await button.click();
        await expect(button).toHaveText(/^Making video, [1-9]/, {
          timeout: 60000,
        });
        await page.keyboard.press("Escape");
        await expect(page.locator("#wrapped-story-view")).toBeHidden();
      }
      expect(broken.filter((text) => text.includes("shader"))).toEqual([]);
    });
  });

  /**
   * Stand in for html-to-image, for reliable headless testing: the page
   * imports the vendored module on the first export, and gets this instead
   */
  const FAKE_HTML_TO_IMAGE =
    "export const toJpeg = () => Promise.resolve(" +
    '"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA");';

  async function fakeHtmlToImage(page: Page): Promise<void> {
    await page.route("**/vendor/html-to-image.mjs*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: FAKE_HTML_TO_IMAGE,
      }),
    );
  }

  test("saves the Wrapped overview as a portrait JPEG", async ({ page }) => {
    await openWrapped(page);
    await waitForWrappedMap(page);
    const downloaded = page.waitForEvent("download");
    const button = page.locator("#wrapped-poster");
    await button.click();
    const poster = await downloaded;
    // Focus left the dialog with a button disabled for the export
    await expect(button).toBeFocused();
    expect(poster.suggestedFilename()).toMatch(/^flown_.*_poster\.jpg$/);
    const bytes = await readFile(await poster.path());
    expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const size = await page.evaluate(
      async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      },
      "data:image/jpeg;base64," + bytes.toString("base64"),
    );
    expect(size).toEqual([1080, 1350]);
  });

  test("export button triggers download", async ({ page }) => {
    await fakeHtmlToImage(page);

    const downloadPromise = page.waitForEvent("download", {
      timeout: 15000,
    });
    await page.locator("#export-btn").click();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^flown_.*\.jpg$/);

    await expect(toastMessage(page, "Map exported")).toBeVisible();
    await expect(page.locator("#export-btn")).toHaveText("Export image");
    await expect(page.locator("#export-btn")).toBeEnabled();
    await expect(page.locator("#replay-btn")).toBeVisible();
  });

  test("exports the whole map beside the statistics (regression)", async ({
    page,
  }) => {
    await toggleStatsPanel(page);
    // A mark at either edge of the map, for the image to have at its own
    await page.evaluate(() => {
      const map = document.getElementById("map")!;
      for (const side of ["left", "right"] as const) {
        const mark = document.createElement("div");
        mark.style.cssText =
          "position:absolute;top:0;width:40px;height:100%;z-index:9;" +
          `background:rgb(255,0,255);${side}:0`;
        map.append(mark);
      }
    });
    const inset = await page
      .locator("#map")
      .evaluate((map) => map.getBoundingClientRect().left);
    expect(inset).toBeGreaterThan(0);

    const downloaded = page.waitForEvent("download");
    await page.locator("#export-btn").click();
    const bytes = await readFile(await (await downloaded).path());
    const edges = await page.evaluate(
      async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const { naturalWidth: width, naturalHeight: height } = image;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        return [10, width - 10].map((x) => [
          ...ctx.getImageData(x, height / 2, 1, 1).data.slice(0, 3),
        ]);
      },
      "data:image/jpeg;base64," + bytes.toString("base64"),
    );
    for (const [red, green, blue] of edges) {
      expect(red).toBeGreaterThan(200);
      expect(green).toBeLessThan(60);
      expect(blue).toBeGreaterThan(200);
    }
  });

  test("export imports html-to-image on demand, reports when it is unavailable and tries again", async ({
    page,
  }) => {
    // The library is not part of the initial page load
    const requested: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("html-to-image"))
        requested.push(request.url());
    });
    expect(
      await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .some((entry) => entry.name.includes("html-to-image")),
      ),
    ).toBe(false);

    await page.route("**/html-to-image*", (route) => route.abort());
    await page.locator("#export-btn").click();

    await expect(
      toastMessage(
        page,
        "Export is unavailable: its code could not be loaded. Check the connection and try again.",
      ),
    ).toBeVisible();
    await expect(page.locator("#export-btn")).toHaveText("Export image");
    await expect(page.locator("#export-btn")).toBeEnabled();
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatch(/\/vendor\/html-to-image\.mjs$/);

    // A browser may answer the import of a URL that failed from memory, so
    // the next export asks for the module under another one
    await page.unroute("**/html-to-image*");
    await fakeHtmlToImage(page);
    const downloadPromise = page.waitForEvent("download", { timeout: 15000 });
    await page.locator("#export-btn").click();

    await downloadPromise;
    expect(requested).toHaveLength(2);
    expect(requested[1]).toMatch(/\/vendor\/html-to-image\.mjs\?retry=1$/);
  });

  test("the vendored html-to-image is a module with the export the page uses", async ({
    page,
  }) => {
    const exportsToJpeg = await page.evaluate(async () => {
      const library = (await import(
        new URL("./vendor/html-to-image.mjs", location.href).href
      )) as { toJpeg?: unknown };
      return typeof library.toJpeg;
    });

    expect(exportsToJpeg).toBe("function");
  });

  test("share button copies a short link to the current view", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    await page.locator("#share-btn").click();

    // With the token, whether the code that packs it had come or the
    // clipboard was handed the link to come (UIToggles.shareLink), which
    // waits for that code: a busy runner may take seconds to fetch it
    await expect(toastMessage(page, "Link copied")).toBeVisible({
      timeout: 20_000,
    });
    const copied = new URL(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    const current = new URL(page.url());
    // The page of the year on the map, whose link preview shows it
    expect(copied.origin).toBe(current.origin);
    expect(copied.pathname).toBe(`/y/${current.searchParams.get("y")}.html`);
    expect([...copied.searchParams.keys()]).toEqual([SHARE_TOKEN_PARAM]);
    // The token resolves to the link in the address bar
    const resolved = unpackShareToken(
      copied.searchParams.get(SHARE_TOKEN_PARAM)!,
    );
    expect(resolved?.toString()).toBe(current.searchParams.toString());
  });
});

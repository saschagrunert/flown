import { test, expect, holdElevationTiles, type Page } from "./fixtures";
import {
  attachErrorCollectors,
  closeMobileSheet,
  expectNoA11yViolations,
  firstPathId,
  expectToggle,
  gotoApp,
  knownYears,
  layerButton,
  openMobileSheet,
  openWrapped,
  readSavedState,
  relevantConsoleErrors,
  selectionParams,
  selectPathForReplay,
  setAircraftFilter,
  setYearFilter,
  toggleLayer,
  togglePathSelection,
  toggleStatsPanel,
  usesMobileBar,
  waitForPathData,
  waitForAircraftFilter,
  waitForAppReady,
  waitForStatsContent,
  waitForYearFilter,
} from "./helpers";
import { packShareToken } from "../../flown/frontend/state/shareTokenPack";
import type { Metadata } from "../../flown/frontend/types";
import {
  attributionControl,
  getCenter,
  getZoom,
  getOrientation,
  jumpToView,
  satelliteOnMap,
  setOrientation,
  waitForMapReady,
  wheelZoomIn,
} from "./map";

/**
 * Whether Reset view offers itself: its button, or on a phone the row of
 * the More sheet, which is only there while the sheet is open
 */
async function expectResetAvailable(
  page: Page,
  mobile: boolean,
  available: boolean,
): Promise<void> {
  if (mobile) await openMobileSheet(page, "more");
  const control = page.locator(
    mobile ? '.sheet-row[data-row="reset-view"]' : "#reset-view-btn",
  );
  await expect(control).toHaveAttribute("aria-disabled", String(!available));
  // A sheet row dims its label and keeps its hint at full strength
  const dimmed = mobile ? control.locator(".sheet-row-label") : control;
  await expect(dimmed).toHaveCSS("opacity", available ? "1" : "0.5");
  if (mobile) await closeMobileSheet(page);
}

test.describe("State Persistence", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test.describe("localStorage", () => {
    test("state is saved to localStorage", async ({ page }) => {
      await page.evaluate(() => localStorage.removeItem("flown-state"));

      await toggleLayer(page, "heatmap");
      await expectToggle(layerButton(page, "heatmap"), false);

      await expect
        .poll(async () => (await readSavedState(page))["heatmapVisible"])
        .toBe(false);
    });

    test("state is restored on reload", async ({ page }) => {
      await toggleLayer(page, "heatmap");
      await expectToggle(layerButton(page, "heatmap"), false);
      await expect
        .poll(async () => (await readSavedState(page))["heatmapVisible"])
        .toBe(false);

      await page.reload();
      await waitForAppReady(page);

      await expectToggle(layerButton(page, "heatmap"), false);
    });

    test("localStorage stores expected state fields", async ({ page }) => {
      await toggleLayer(page, "heatmap");
      await expect
        .poll(async () => (await readSavedState(page))["heatmapVisible"])
        .toBe(false);

      let state = await readSavedState(page);

      const expectedKeys = [
        "schemaVersion",
        "heatmapVisible",
        "altitudeVisible",
        "airspeedVisible",
        "airportsVisible",
        "selectedAircraft",
        "selectedPathIds",
        "statsPanelVisible",
        "isolateSelection",
      ];

      for (const key of expectedKeys) {
        expect(state).toHaveProperty(key);
      }

      // The year and the view are those of any first visit until changed
      const own = ["selectedYear", "center", "zoom", "bearing", "pitch"];
      for (const key of own) expect(state).not.toHaveProperty(key);
      await setYearFilter(page, "all");
      await waitForYearFilter(page, "all");
      await setOrientation(page, { bearing: 30, pitch: 0 });
      await expect
        .poll(async () => (await readSavedState(page))["bearing"])
        .toBe(30);
      state = await readSavedState(page);
      for (const key of own) expect(state).toHaveProperty(key);
    });

    /** Publish the site without the flights of its newest year, or with */
    async function publishNewestYear(page: Page, on: boolean): Promise<void> {
      await page.unroute("**/metadata.json*");
      if (on) return;
      await page.route("**/metadata.json*", async (route) => {
        const response = await route.fetch();
        const metadata = (await response.json()) as Metadata;
        const newest = Math.max(...metadata.available_years);
        metadata.available_years = metadata.available_years.filter(
          (year) => year !== newest,
        );
        await route.fulfill({ response, json: metadata });
      });
    }

    test("a visitor who chose no year gets a new one once the site has it", async ({
      page,
    }) => {
      const newest = await page.evaluate(() => window.mapApp!.selectedYear);
      const year = page.locator("#year-select");
      await publishNewestYear(page, false);
      await page.evaluate(() => {
        window.mapApp!.stateManager.cancelSave();
        localStorage.removeItem("flown-state");
      });
      await gotoApp(page);
      await expect(year).not.toHaveValue(newest);
      // What the page saves of its own accord
      await page.evaluate(() => window.mapApp!.stateManager.flush());

      await publishNewestYear(page, true);
      await gotoApp(page);
      await expect(year).toHaveValue(newest);
    });

    test("a selection keeps the year it was made in once the site has a new one", async ({
      page,
    }) => {
      const newest = await page.evaluate(() => window.mapApp!.selectedYear);
      const year = page.locator("#year-select");
      await publishNewestYear(page, false);
      await page.evaluate(() => {
        window.mapApp!.stateManager.cancelSave();
        localStorage.removeItem("flown-state");
      });
      await gotoApp(page);
      const before = await year.inputValue();
      expect(before).not.toBe(newest);
      await togglePathSelection(page, await firstPathId(page), 1);
      await page.evaluate(() => window.mapApp!.stateManager.flush());

      await publishNewestYear(page, true);
      await gotoApp(page);
      await expect(year).toHaveValue(before);
      expect(
        await page.evaluate(() => window.mapApp!.selectedPathIds.size),
      ).toBe(1);
    });

    test("a switch pressed before the years are known does not pick all of them", async ({
      page,
    }) => {
      const newest = await page.evaluate(() => window.mapApp!.selectedYear);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/metadata.json*", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto("/");
      await page.waitForFunction(() => !!window.mapApp?.uiToggles);
      await page.evaluate(() => {
        window.mapApp!.satelliteVisible = true;
      });
      await expect
        .poll(() => new URL(page.url()).searchParams.get("s"))
        .toBe("1");
      expect(new URL(page.url()).searchParams.has("y")).toBe(false);
      expect(await readSavedState(page)).not.toHaveProperty("selectedYear");

      release();
      await waitForAppReady(page);
      await gotoApp(page);
      await expect(page.locator("#year-select")).toHaveValue(newest);
      await expectToggle(layerButton(page, "satellite"), true);
    });

    test("a selection made on the start view opens there again", async ({
      page,
    }) => {
      const view = async () => [
        ...Object.values(await getCenter(page)),
        await getZoom(page),
      ];
      const start = await view();
      // The shortest flight, a speck there, which a link would open on
      const id = await page.evaluate(() => {
        const lengths = new Map<number, number>();
        for (const { path_id, coords } of window.mapApp!.currentData!
          .path_segments) {
          const [[a, b], [c, d]] = coords;
          lengths.set(
            path_id,
            (lengths.get(path_id) ?? 0) + Math.hypot(a - c, b - d),
          );
        }
        return [...lengths].sort((x, y) => x[1] - y[1])[0]![0];
      });
      await togglePathSelection(page, id, 1);
      await page.evaluate(() => window.mapApp!.stateManager.flush());
      expect(await readSavedState(page)).not.toHaveProperty("center");

      // The bare address, as a bookmark has it
      await gotoApp(page);
      expect(
        await page.evaluate(() => [...window.mapApp!.selectedPathIds]),
      ).toEqual([id]);
      // The profile of the selection is what the view would wait for
      // (PathSelection.frame), and the camera set out within a frame of it
      await expect(page.locator("#flight-profile")).toBeVisible();
      await page.waitForTimeout(500);
      const next = await view();
      next.forEach((value, i) => expect(value).toBeCloseTo(start[i]!, 3));
    });

    test("selected path IDs persist across reload", async ({ page }) => {
      await selectPathForReplay(page);

      await expect
        .poll(async () => {
          const ids = (await readSavedState(page))["selectedPathIds"];
          return Array.isArray(ids) ? ids.length : 0;
        })
        .toBe(1);

      await page.reload();
      await waitForAppReady(page);

      await page.waitForFunction(
        () => window.mapApp!.selectedPathIds.size > 0,
        undefined,
        { timeout: 15000 },
      );
      expect(
        await page.evaluate(() => window.mapApp!.selectedPathIds.size),
      ).toBe(1);
    });
  });

  test.describe("URL and localStorage Combinations", () => {
    // On a phone (the mobile and webkit projects, software WebGL at the
    // phone's pixel ratio) the tests here load the page two or three times,
    // or turn the globe on and off through the sheet: on green runs they
    // took 17 to 20 s, and up to 38 s (63 % of the 60 s) when the runners
    // slowed down, as on 2026-10-23, when the visual and webkit jobs ran
    // out of time. Half a minute more for them alone, not the whole project.
    test.beforeEach(({ isMobile }, testInfo) => {
      if (isMobile) testInfo.setTimeout(testInfo.timeout + 30000);
    });

    test("a link opens what it names, whatever is saved", async ({ page }) => {
      const years = await knownYears(page);
      expect(
        years.length,
        "two years to switch between",
      ).toBeGreaterThanOrEqual(2);
      const [saved, linked] = years.slice(-2) as [string, string];

      // What the link carries, of the newest year, which a first visit opens
      await waitForYearFilter(page, linked);
      await waitForPathData(page);
      const { id, aircraft } = await page.evaluate(() => {
        const path = window.mapApp!.fullPathInfo!.find(
          (info) => info.aircraft_registration,
        )!;
        return { id: path.id, aircraft: path.aircraft_registration! };
      });

      // What this device keeps, all of it something else
      await setYearFilter(page, saved);
      await waitForYearFilter(page, saved);
      const own = await firstPathId(page);
      expect(own).not.toBe(id);
      await togglePathSelection(page, own, 1);
      await toggleLayer(page, "heatmap");
      await jumpToView(page, [52, 13], 8);
      await expect
        .poll(() => readSavedState(page))
        .toMatchObject({
          selectedYear: saved,
          selectedPathIds: [own],
          heatmapVisible: false,
          center: { lat: expect.closeTo(52, 1), lng: expect.closeTo(13, 1) },
        });

      await gotoApp(
        page,
        `/?y=${linked}&a=${aircraft}&v=110100000&${selectionParams(id)}` +
          "&lat=48.000000&lng=11.000000&z=10.00",
      );

      await expect(page.locator("#year-select")).toHaveValue(linked);
      await expect(page.locator("#aircraft-select")).toHaveValue(aircraft);
      await expectToggle(layerButton(page, "heatmap"), true);
      await expectToggle(layerButton(page, "altitude"), true);
      await expect
        .poll(() => page.evaluate(() => [...window.mapApp!.selectedPathIds]))
        .toEqual([id]);
      const center = await getCenter(page);
      expect(center.lat).toBeCloseTo(48, 1);
      expect(center.lng).toBeCloseTo(11, 1);
      expect(await getZoom(page)).toBeCloseTo(10, 1);
    });

    test("a legacy shared link keeps its flags and drops the hide-controls bit", async ({
      page,
    }) => {
      // The 8th slot of the visibility string carried the hide-controls
      // flag. The feature is gone but links minted before it went away
      // still set the bit, and the share mode flag behind it has to survive
      // the slot being ignored rather than shifting by one. Share mode only
      // sticks with a selection to share, so the link carries one.
      await gotoApp(page);
      const pathId = await firstPathId(page);
      await gotoApp(page, `/?v=100100011&${selectionParams(pathId)}`);

      await expect(page.locator("#isolate-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(await page.evaluate(() => window.mapApp!.isolateSelection)).toBe(
        true,
      );

      for (const [layer, pressed] of [
        ["heatmap", "true"],
        ["altitude", "false"],
        ["airspeed", "false"],
        ["airports", "true"],
      ] as const) {
        await expect(layerButton(page, layer), layer).toHaveAttribute(
          "aria-pressed",
          pressed,
        );
      }
      await expect(page.locator("#stats-panel")).toBeHidden();
      await expect(page.locator("#wrapped-modal")).toBeHidden();

      // The chrome the legacy bit used to hide is on screen either way
      const controls = (await usesMobileBar(page))
        ? "#mobile-bar"
        : "#left-buttons";
      await expect(page.locator(controls)).toBeVisible();

      // And the link the app writes back no longer carries the bit
      await expect
        .poll(() => new URL(page.url()).searchParams.get("v"))
        .toBe("100100001");
    });

    test("URL stats panel visibility is restored", async ({ page }) => {
      await gotoApp(page, "/?v=100111000");

      await expect(page.locator("#stats-panel")).toBeVisible();
      // Its figures follow with the Wrapped bundle, which a page opening
      // with the panel fetches ahead (ui/statsPanel.ts)
      const panel = await waitForStatsContent(page);
      await expect(panel).toContainText("Flights");
      await expect(panel.locator(".stats-loading")).toHaveCount(0);
    });

    test.describe("a link to a flight without a view", () => {
      /** The link to the shortest flight, as its page f/<id>.html has it */
      async function linkToShortest(
        page: Page,
      ): Promise<{ id: number; link: string }> {
        await gotoApp(page);
        const { id, year } = await page.evaluate(() => {
          const app = window.mapApp!;
          const lengths = new Map<number, number>();
          for (const { path_id, coords } of app.currentData!.path_segments) {
            const [[a, b], [c, d]] = coords;
            lengths.set(
              path_id,
              (lengths.get(path_id) ?? 0) + Math.hypot(a - c, b - d),
            );
          }
          const [shortest] = [...lengths].sort((x, y) => x[1] - y[1])[0]!;
          return { id: shortest, year: app.selectedYear };
        });
        return { id, link: `/?y=${year}&${selectionParams(id)}` };
      }

      /**
       * Wait until the map is on the flight: how far it spans the map, of
       * its width or height. It was a speck on the view of the whole site.
       */
      async function expectOnFlight(page: Page, id: number): Promise<void> {
        const span = () =>
          page.evaluate((flight) => {
            const app = window.mapApp;
            if (!app?.currentData) return 0;
            const points = app.currentData.path_segments
              .filter((s) => s.path_id === flight)
              .map(({ coords: [[lat, lng]] }) => app.map!.project([lng, lat]));
            const size = (axis: "x" | "y"): number =>
              Math.max(...points.map((p) => p[axis])) -
              Math.min(...points.map((p) => p[axis]));
            const { width, height } = app
              .map!.getContainer()
              .getBoundingClientRect();
            return Math.max(size("x") / width, size("y") / height);
          }, id);
        await expect.poll(span, { timeout: 15000 }).toBeGreaterThan(0.1);
      }

      test("opens on the flight (regression)", async ({ page }) => {
        const { id, link } = await linkToShortest(page);
        await gotoApp(page, link);
        await expectOnFlight(page, id);
        // And the address has the view from then on
        await expect.poll(() => page.url()).toContain("&lat=");
      });

      test("copied from the list, opens on it and leaves the visitor's own view alone (regression)", async ({
        page,
      }) => {
        const { id } = await linkToShortest(page);
        const own = {
          schemaVersion: 4,
          selectedYear: "all",
          selectedPathIds: [],
        };
        const link = await page.evaluate(async (id) => {
          const app = window.mapApp!;
          // Ticked in the Flights tab, which leaves the map where it is
          app.store.batch(() => {
            app.statsPanelVisible = app.flightListVisible = true;
            app.selectedPathIds = new Set([id]);
          });
          // A phone would open its share sheet
          Object.defineProperty(navigator, "share", { value: undefined });
          return new Promise<string>((resolve) => {
            const clipboard = {
              writeText: (text: string) => Promise.resolve(resolve(text)),
              // The link to come, see UIToggles.shareLink
              write: async ([item]: ClipboardItem[]) =>
                resolve(await (await item!.getType("text/plain")).text()),
            };
            Object.defineProperty(navigator, "clipboard", { value: clipboard });
            void app.uiToggles.shareLink();
          });
        }, id);
        expect(new URL(link).pathname).toBe(`/f/${id.toString(36)}.html`);

        // What the one who opens the link has here
        await page.addInitScript((own) => {
          if (location.search.startsWith("?c="))
            localStorage.setItem("flown-state", JSON.stringify(own));
        }, own);
        await gotoApp(page, link);
        await expectOnFlight(page, id);
        await expect(page.locator("#stats-panel")).toBeHidden();
        await expect.poll(() => page.url()).toContain("&lat=");
        expect(await readSavedState(page)).toEqual(own);
        // Nor does a reload save it, which finds an ordinary link
        await page.reload();
        await waitForAppReady(page);
        await page.evaluate(() => window.mapApp!.stateManager.flush());
        expect(await readSavedState(page)).toEqual(own);

        // The visitor's from their first change on
        await toggleLayer(page, "heatmap");
        await expect
          .poll(async () => (await readSavedState(page))["selectedPathIds"])
          .toEqual([id]);
      });

      test("opens on the flight after a reload while it loads", async ({
        page,
      }) => {
        const { id, link } = await linkToShortest(page);
        // The year never comes, as on a line about to drop
        await page.route("**/data/*/data.json*", () => {});
        await page.goto(link);
        // The page has written its state into the address by now, a layer
        // switched meanwhile included, and no view nobody chose
        await page.waitForFunction(() => window.mapApp?.stateManager);
        await page.evaluate(() => (window.mapApp!.airportsVisible = false));
        await expect.poll(() => page.url()).toContain("&v=");
        expect(page.url()).not.toContain("lat=");

        await page.unroute("**/data/*/data.json*");
        await page.reload();
        await expectOnFlight(page, id);
      });

      test("opens on the flight once the browser is back online", async ({
        page,
      }) => {
        const { id, link } = await linkToShortest(page);
        await page.route("**/data/*/data.json*", (route) => route.abort());
        await page.goto(link);
        await expect(page.locator("#map-empty")).toBeVisible();

        await page.unroute("**/data/*/data.json*");
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await expectOnFlight(page, id);
      });
    });

    test("a selection too large for the address survives a reload", async ({
      page,
    }) => {
      const pathId = await firstPathId(page);
      // Beside it as many ids as a large log has flights, which this site
      // has not: they are dropped once the data is in
      await page.evaluate((id) => {
        const app = window.mapApp!;
        const others = Array.from({ length: 999 }, (_, i) => 2 ** 40 - 1 - i);
        app.stateManager.updateUrl({
          schemaVersion: 4,
          selectedYear: app.selectedYear,
          selectedPathIds: [id, ...others],
        });
      }, pathId);
      expect(new URL(page.url()).search.length).toBeLessThan(6000);

      await page.reload();
      await waitForAppReady(page);

      expect(
        await page.evaluate(() => [...window.mapApp!.selectedPathIds]),
      ).toEqual([pathId]);
    });

    test("a linked flight that no longer exists is dropped with the share mode flag", async ({
      page,
    }) => {
      const pathId = await firstPathId(page);
      // Ids are content hashes, so a flight removed from the export leaves
      // an id behind that nothing answers to
      const missing = await page.evaluate(() => {
        const known = new Set(window.mapApp!.fullPathInfo!.map((p) => p.id));
        let id = 1;
        while (known.has(id)) id++;
        return id;
      });

      // Of every year: a dataset of one year has none of the others,
      // whose flights share mode keeps under the chip's "not in" the year
      await gotoApp(page, `/?v=100100001&y=all&${selectionParams(missing)}`);

      expect(
        await page.evaluate(() => ({
          selected: window.mapApp!.selectedPathIds.size,
          isolate: window.mapApp!.isolateSelection,
        })),
      ).toEqual({ selected: 0, isolate: false });
      await expect(page.locator("#isolate-btn")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // A flight that still exists keeps its place in the same link
      await gotoApp(page, `/?${selectionParams(missing, pathId)}`);

      expect(
        await page.evaluate(() => [...window.mapApp!.selectedPathIds]),
      ).toEqual([pathId]);
      // The link spells ids in base 36 (schema 4)
      await expect
        .poll(() => new URL(page.url()).searchParams.get("p"))
        .toBe(pathId.toString(36));
    });

    test("localStorage is used when no URL params present", async ({
      page,
    }) => {
      await toggleLayer(page, "heatmap");
      await expect
        .poll(async () => (await readSavedState(page))["heatmapVisible"])
        .toBe(false);

      await gotoApp(page, "/");

      await expectToggle(layerButton(page, "heatmap"), false);
    });

    test("a shared link that cannot be read leaves the saved view alone until the visitor changes something", async ({
      page,
    }) => {
      await toggleLayer(page, "heatmap");
      await setOrientation(page, { bearing: 60, pitch: 0 });
      await expect
        .poll(async () => (await readSavedState(page))["bearing"])
        .toBe(60);
      const own = await readSavedState(page);

      await gotoApp(page, "/?c=BAvbroken");
      await expectToggle(layerButton(page, "heatmap"), true);
      // The defaults are in the address now, and there for a reload
      await expect
        .poll(() => new URL(page.url()).searchParams.has("lat"))
        .toBe(true);
      expect(await readSavedState(page)).toEqual(own);
      await page.reload();
      await waitForAppReady(page);
      await page.evaluate(() => window.mapApp!.stateManager.flush());
      expect(await readSavedState(page)).toEqual(own);

      // Nor does a look at the statistics or Wrapped, which saved the
      // defaults over it
      await toggleStatsPanel(page);
      await openWrapped(page);
      await page.keyboard.press("Escape");
      await expect(page.locator("#wrapped-modal")).toBeHidden();
      await page.evaluate(() => window.mapApp!.stateManager.flush());
      expect(await readSavedState(page)).toEqual(own);

      await toggleLayer(page, "aviation");
      await expect
        .poll(async () => (await readSavedState(page))["aviationVisible"])
        .toBe(true);
    });

    test("a single notch of the wheel moves the map of a copied link for the visitor (regression)", async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, "A phone has no mouse wheel");
      await toggleLayer(page, "heatmap");
      await expect
        .poll(async () => (await readSavedState(page))["heatmapVisible"])
        .toBe(false);

      // MapLibre starts the zoom without the event it came from
      await gotoApp(page, "/?c=BAvbroken");
      await wheelZoomIn(page);
      await expect
        .poll(() => readSavedState(page))
        .toMatchObject({ heatmapVisible: true, zoom: expect.any(Number) });
    });

    test("a link by the page of its preview opens the view it carries, also once that page is gone", async ({
      page,
    }) => {
      const id = await firstPathId(page);
      const year = await page.evaluate(() => window.mapApp!.selectedYear);
      const view = "v=010100000&lat=50.500000&lng=9.500000&z=7.00";
      const flight = `y=${year}&${selectionParams(id)}&${view}`;
      // The page of a flight (previews.py), which goes on to the map
      await gotoApp(
        page,
        `/f/${id.toString(36)}.html?c=${packShareToken(flight)}`,
      );
      expect(new URL(page.url()).pathname).toBe("/");
      await expectToggle(layerButton(page, "altitude"), true);
      await expect.poll(() => new URL(page.url()).search.slice(1)).toBe(flight);

      // That of a flight that has left the site: a host that serves 404.html
      // for a missing file answers with it
      const gone = await page.request.get("/404.html");
      await page.route("**/f/zzz.html*", async (route) =>
        route.fulfill({
          status: 404,
          contentType: "text/html",
          body: await gone.text(),
        }),
      );
      const left = `y=${year}&${selectionParams(35 * 36 * 36 + 35 * 36 + 35)}`;
      await gotoApp(page, `/f/zzz.html?c=${packShareToken(`${left}&${view}`)}`);
      expect(new URL(page.url()).pathname).toBe("/");
      await expect
        .poll(() => new URL(page.url()).search.slice(1))
        .toBe(`y=${year}&${view}`);
      // And without a view, the map of a first visit
      await gotoApp(page, "/f/zzz.html");
      expect(new URL(page.url()).pathname).toBe("/");

      // Any other missing address keeps the page: the map need not be the
      // directory above it, which could answer with this page again
      await page.route("**/zzz.html*", async (route) =>
        route.fulfill({
          status: 404,
          contentType: "text/html",
          body: await gone.text(),
        }),
      );
      await page.goto("/zzz.html?c=1");
      await expect(page.getByRole("link")).toHaveText("Open the map");
      expect(new URL(page.url()).pathname).toBe("/zzz.html");
    });

    test("the pages of the link previews need no other file to send a link on", async ({
      page,
      context,
    }) => {
      const year = await page.evaluate(() => window.mapApp!.selectedYear);
      const id = (await firstPathId(page)).toString(36);
      const opened = await context.newPage();
      const errors = await attachErrorCollectors(opened);
      // The connection drops behind the page. The map stands in for itself:
      // its own files would not arrive either
      await opened.route("**/*", (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === "/") return route.fulfill({ body: "The map" });
        return route.request().isNavigationRequest()
          ? route.fallback()
          : route.abort();
      });
      for (const preview of [`f/${id}`, `y/${year}`]) {
        await opened.goto(`/${preview}.html?c=token`);
        await opened.waitForURL("/?c=token");
        // Without a token, to the plain flight or year
        await opened.goto(`/${preview}.html`);
        await opened.waitForURL((url) => url.pathname === "/");
        expect(new URL(opened.url()).searchParams.get("y")).toBe(String(year));
      }
      expect(errors.cspViolations).toEqual([]);
      expect(relevantConsoleErrors(errors)).toEqual([]);
    });

    test("URL updates when state changes", async ({ page }) => {
      await toggleLayer(page, "heatmap");

      // The first flag is the heatmap; every other flag keeps its default
      await expect
        .poll(() => new URL(page.url()).searchParams.get("v"))
        .toBe("000100000");
    });

    test("a link restores the bearing, the pitch and the globe", async ({
      page,
    }) => {
      await gotoApp(page, "/?lat=50.5&lng=9.5&z=7&b=-40.5&t=35&g=1");

      expect(await getOrientation(page)).toEqual({
        bearing: -40.5,
        pitch: 35,
        projection: "globe",
      });
      await expect(layerButton(page, "globe")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });

    test("a link from before the map could turn opens north up, flat and in Mercator", async ({
      page,
    }) => {
      // What is saved on this device must not leak into an old link
      await setOrientation(page, { bearing: 90, pitch: 30 });
      await toggleLayer(page, "globe");
      await expect
        .poll(async () => (await readSavedState(page))["bearing"])
        .toBe(90);

      await gotoApp(page, "/?lat=50.5&lng=9.5&z=7");

      expect(await getOrientation(page)).toEqual({
        bearing: 0,
        pitch: 0,
        projection: "mercator",
      });
    });

    test("the link carries the orientation only while it is not the default", async ({
      page,
    }) => {
      const params = (): URLSearchParams => new URL(page.url()).searchParams;

      await setOrientation(page, { bearing: 120.26, pitch: 45 });
      await toggleLayer(page, "globe");

      // The globe is the change made last, and the link is written with a delay
      await expect.poll(() => params().get("g")).toBe("1");
      expect(params().get("b")).toBe("120.3");
      expect(params().get("t")).toBe("45");

      await setOrientation(page, { bearing: 0, pitch: 0 });
      await toggleLayer(page, "globe");

      await expect.poll(() => params().has("g")).toBe(false);
      expect(params().has("b")).toBe(false);
      expect(params().has("t")).toBe(false);
    });

    test("the orientation saved on this device comes back on reload", async ({
      page,
    }) => {
      await setOrientation(page, { bearing: -75, pitch: 20 });
      await toggleLayer(page, "globe");
      await expect
        .poll(async () => (await readSavedState(page))["globeVisible"])
        .toBe(true);

      await gotoApp(page, "/");

      expect(await getOrientation(page)).toEqual({
        bearing: -75,
        pitch: 20,
        projection: "globe",
      });
    });

    test("combined URL params are applied together", async ({ page }) => {
      const year = (await knownYears(page))[0]!;

      await gotoApp(page, `/?y=${year}&v=000100000`);

      await expect(page.locator("#year-select")).toHaveValue(year);
      await expectToggle(layerButton(page, "heatmap"), false);
      await expectToggle(layerButton(page, "airports"), true);
    });
  });

  test("Reset view fits between the panels with Layers collapsed @desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    const reset = async (): Promise<number> => {
      await setOrientation(page, { bearing: 20, pitch: 0 });
      // The reset button itself is inside Layers.
      await page.evaluate(() => window.mapApp!.resetView());
      await waitForMapReady(page);
      await expect
        .poll(async () => (await getOrientation(page)).bearing)
        .toBe(0);
      return getZoom(page);
    };
    const expanded = await reset();
    await page.locator("#layers-disclosure").click();
    await expect(page.locator("#layers-disclosure")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(await reset()).toBeCloseTo(expanded, 4);
  });

  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    test(`Reset view closes the statistics and lands on the start view (${reducedMotion}) @desktop`, async ({
      page,
    }) => {
      // Fitted while the rail slid shut, it was a view for half the map,
      // or none that fits
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoApp(page);
      const start = [await getZoom(page), await getCenter(page)] as const;
      await toggleStatsPanel(page);
      await page.locator("#flights-tab").click();
      await page.locator("#flight-list-panel .flight-btn").first().click();
      await expect.poll(() => getZoom(page)).not.toBeCloseTo(start[0], 1);
      await waitForMapReady(page);

      await page.locator("#reset-view-btn").click();

      await expect(page.locator("#stats-rail")).toBeHidden();
      await expect.poll(() => getZoom(page)).toBeCloseTo(start[0], 3);
      await expect
        .poll(async () => (await getCenter(page)).lng)
        .toBeCloseTo(start[1].lng, 3);
    });
  }

  test("Reset view goes back to a first visit, saved and linked @heavy", async ({
    page,
  }) => {
    // About forty steps, the 3D view on the globe among them, where every
    // step takes a second in software WebGL with a browser per core: 35 s
    // on a desktop in CI, and up to 44 s (73 % of a minute) among the
    // phone's specs, which run it beside three other browsers rather than
    // in a heavy job of their own. The globe shades the relief at every
    // zoom, which this spec does not look at: without its tiles there is
    // nothing to shade, and the turn does not wait for them
    // (holdElevationTiles).
    test.setTimeout(90000);
    await holdElevationTiles(page);
    const mobile = await usesMobileBar(page);
    // Nothing to reset on a first visit: announced and dimmed, like Share
    // mode with nothing selected
    await expectResetAvailable(page, mobile, false);
    const years = await knownYears(page);
    const newest = await page.evaluate(() => window.mapApp!.selectedYear);
    expect(newest).toBe(String(Math.max(...years.map(Number))));
    // Another year when the data has one, and all of them otherwise
    const otherYear = years.find((year) => year !== newest) ?? "all";

    // Change everything Reset view covers: the filters first, since they
    // drop the selection
    await setYearFilter(page, otherYear);
    await waitForYearFilter(page, otherYear);
    const aircraft = await page
      .locator("#aircraft-select option:not([value='all'])")
      .first()
      .getAttribute("value");
    await setAircraftFilter(page, aircraft!);
    await waitForAircraftFilter(page, aircraft!);
    // A flight the filters keep
    await waitForPathData(page);
    const pathId = await page.evaluate(
      (registration) =>
        window.mapApp!.fullPathInfo!.find(
          (path) => path.aircraft_registration === registration,
        )!.id,
      aircraft!,
    );
    await togglePathSelection(page, pathId, 1);
    await toggleLayer(page, "heatmap");
    await toggleLayer(page, "airports");
    await toggleLayer(page, "aviation");
    await toggleLayer(page, "globe");
    if (mobile) {
      await openMobileSheet(page, "layers");
      await page.locator('.sheet-row[data-row="three-d"]').click();
      await closeMobileSheet(page);
    } else {
      await page.locator("#three-d-btn").click();
    }
    await expect(page.locator("#three-d-btn")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await setOrientation(page, { bearing: 70, pitch: 40 }, { idle: false });
    await expectResetAvailable(page, mobile, true);

    if (mobile) {
      await openMobileSheet(page, "more");
      await page.locator('.sheet-row[data-row="reset-view"]').click();
    } else {
      await page.getByRole("button", { name: /^Reset view/ }).click();
    }

    await waitForYearFilter(page, newest);
    await waitForAircraftFilter(page, "all");
    await expect(page.locator("#year-select")).toHaveValue(newest);
    await expect(page.locator("#aircraft-select")).toHaveValue("all");
    for (const [layer, on] of [
      ["heatmap", true],
      ["airports", true],
      ["altitude", false],
      ["aviation", false],
      ["globe", false],
    ] as const) {
      await expect(layerButton(page, layer), layer).toHaveAttribute(
        "aria-pressed",
        String(on),
      );
    }
    await expect(page.locator("#three-d-btn")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(await page.evaluate(() => window.mapApp!.selectedPathIds.size)).toBe(
      0,
    );

    // North up and flat over the bounds a first visit is fitted to, on a
    // phone above the bar as well
    await waitForMapReady(page);
    expect(await getOrientation(page)).toEqual({
      bearing: 0,
      pitch: 0,
      projection: "mercator",
    });
    const camera = await page.evaluate((phone) => {
      const app = window.mapApp!;
      const map = app.map!;
      const [[south, west], [north, east]] = app.config.bounds;
      const root = getComputedStyle(document.documentElement);
      const bar = phone
        ? parseFloat(root.getPropertyValue("--mobile-bar-h")) +
          parseFloat(root.getPropertyValue("--summary-h"))
        : 0;
      const fit = map.cameraForBounds(
        [
          [west, south],
          [east, north],
        ],
        { padding: { top: 48, right: 48, bottom: 48 + bar, left: 48 } },
      )!;
      const center = map.getCenter();
      const target = fit.center as { lng: number; lat: number };
      return {
        zoom: [map.getZoom(), fit.zoom!],
        lng: [center.lng, target.lng],
        lat: [center.lat, target.lat],
      };
    }, mobile);
    for (const [actual, expected] of Object.values(camera)) {
      expect(actual).toBeCloseTo(expected!, 4);
    }
    // Once the fit is over, there is nothing left to reset
    await expectResetAvailable(page, mobile, false);

    // Saved, the year and the view as none, which a next visit opens on as
    // a first one does, and linked, so a reload opens on the same view
    await expect
      .poll(async () => {
        const saved = await readSavedState(page);
        return [
          saved["selectedYear"],
          saved["heatmapVisible"],
          saved["bearing"],
        ];
      })
      .toEqual([undefined, true, undefined]);
    const params = new URL(page.url()).searchParams;
    expect(params.get("y")).toBe(newest);
    for (const key of ["a", "p", "v", "g", "d", "b", "t"]) {
      expect(params.has(key), key).toBe(false);
    }
  });

  test("the satellite switch shows the imagery and its credit, kept in the link until Reset view", async ({
    page,
  }) => {
    const mobile = await usesMobileBar(page);
    const credit = attributionControl(page);
    await expect(credit).not.toContainText("EOxCloudless");

    await toggleLayer(page, "satellite");

    await expect.poll(() => satelliteOnMap(page)).toBe(true);
    await expect(credit).toContainText("EOxCloudless");
    await expect
      .poll(() => new URL(page.url()).searchParams.get("s"))
      .toBe("1");

    // The link opens with it on, and so does this device's saved state
    await gotoApp(page, new URL(page.url()).search);
    await expect(layerButton(page, "satellite")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect.poll(() => satelliteOnMap(page)).toBe(true);
    await expect(credit).toContainText("EOxCloudless");

    // Part of what a first visit shows, which has it off
    if (mobile) {
      await openMobileSheet(page, "more");
      await page.locator('.sheet-row[data-row="reset-view"]').click();
    } else {
      await page.getByRole("button", { name: /^Reset view/ }).click();
    }
    await expect(layerButton(page, "satellite")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect.poll(() => satelliteOnMap(page)).toBe(false);
    await expect(credit).not.toContainText("EOxCloudless");
    await expect
      .poll(() => new URL(page.url()).searchParams.has("s"))
      .toBe(false);
  });
});

/** With reduced motion, as the projects ask for: no intro is drawn */
test("a link of shared flights speaks to whoever opened it, with the way out in words", async ({
  page,
}) => {
  await gotoApp(page);
  const link = await page.evaluate(() => {
    const app = window.mapApp!;
    const ids = app.fullPathInfo!.slice(0, 2).map(({ id }) => id.toString(36));
    // Share mode on, and the mark Copy link puts on such a link
    return `/?y=${app.selectedYear}&p=${ids.join()}&sv=4&v=100100001&i=1`;
  });
  await gotoApp(page, link);

  const count = page.locator("#selection-chip-count");
  const exit = page.locator("#selection-exit-btn");
  await expect(count).toHaveText("2 shared flights");
  await expect(exit).toHaveAccessibleName(/^See all flights/);
  await expect(page.locator(".overview-label").first()).toHaveText(/, shared$/);
  // Neither cut short, on a phone either
  for (const part of [count, exit.locator(".control-label")]) {
    await expect(part).toBeVisible();
    expect(
      await part.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
  }
  await expectNoA11yViolations(page, "a link's shared flights", (builder) =>
    builder.include("#selection-chip"),
  );

  // Beside the statistics, and over their sheet on the narrowest phones, the
  // words of the way out leave the count and the sheet's title alone
  await page.evaluate(() => {
    window.mapApp!.statsPanelVisible = true;
  });
  await expect(page.locator(".stats-title-text")).toHaveText(
    "Statistics of the selection",
  );
  const size = page.viewportSize()!;
  for (const width of [320, 360, 375, 768, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(exit).toBeVisible();
    const box = (await page.locator("#selection-chip").boundingBox())!;
    if (width < 768) {
      const title = await page.locator(".stats-title-text").evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().right;
      });
      expect(title, `the title at ${width} px`).toBeLessThanOrEqual(box.x);
    } else {
      expect(box.height, `one line at ${width} px`).toBeLessThan(50);
    }
  }
  await page.evaluate(() => {
    window.mapApp!.statsPanelVisible = false;
  });
  await page.setViewportSize(size);

  await exit.click();
  await expect(count).toHaveText("2 flights selected");
  await expect(exit).toBeHidden();
});

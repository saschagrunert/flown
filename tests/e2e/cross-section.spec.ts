/**
 * The cross-section (ui/crossSection.ts): a line drawn across a flight on
 * the map, and the chart of the time spent along it with its summary.
 */
import { test, expect, type Page } from "./fixtures";
import {
  expectNoA11yViolations,
  findSegmentFarFromAirports,
  gotoApp,
} from "./helpers";
import { setView } from "./map";

/** A line across the flight at `coord`, in page pixels, A and B */
async function lineAcross(
  page: Page,
  coord: number[],
): Promise<[{ x: number; y: number }, { x: number; y: number }]> {
  return page.evaluate(([lat, lon]) => {
    const map = window.mapApp!.map!;
    const segments = window.mapApp!.currentData!.path_segments;
    const segment = segments.find(
      (one) => one.coords[1][0] === lat && one.coords[1][1] === lon,
    )!;
    const [[lat0, lon0], [lat1, lon1]] = segment.coords;
    const from = map.project([lon0, lat0]);
    const to = map.project([lon1, lat1]);
    const at = map.project([lon!, lat!]);
    // Across the segment, 100 px either side of it
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const nx = -(to.y - from.y) / length;
    const ny = (to.x - from.x) / length;
    const box = map.getContainer().getBoundingClientRect();
    return [
      { x: box.left + at.x - nx * 100, y: box.top + at.y - ny * 100 },
      { x: box.left + at.x + nx * 100, y: box.top + at.y + ny * 100 },
    ];
  }, coord);
}

test.describe("Cross-section", () => {
  test.beforeEach(async ({ page, isMobile }) => {
    test.skip(isMobile, "Drives the desktop column's control");
    await gotoApp(page);
  });

  test("a line drawn across a flight shows the chart with its summary", async ({
    page,
  }) => {
    const found = await findSegmentFarFromAirports(page);
    expect(found).not.toBeNull();
    const [a, b] = await lineAcross(page, found!.coord);

    await page.locator("#tools-menu summary").click();
    const control = page.locator("#cross-section-btn");
    await control.click();
    const panel = page.locator("#cross-section");
    await expect(panel).toBeVisible();
    await expect(control).toHaveAttribute("aria-pressed", "true");
    await expect(panel.locator(".section-hint")).toContainText("two points");

    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);

    // The chart, its figures and the summary a screen reader gets
    const plot = panel.locator(".section-plot");
    await expect(plot).toBeVisible();
    await expect(plot).toHaveAttribute("role", "img");
    await expect(plot).toHaveAttribute(
      "aria-label",
      /^Cross-section: [\d,]+ (s|min|h)( \d+ min)? from \d+ flights? within [\d.]+ k?m of a line of [\d.,]+ km/,
    );
    await expect(panel.locator(".profile-stats")).toContainText("Time");
    await expect(panel.locator(".profile-axis")).toContainText("B");
    // The corridor is on the map with its two ends
    await expect(page.locator(".section-handle")).toHaveCount(2);
    expect(
      await page.evaluate(
        () => !!window.mapApp!.map!.getLayer("cross-section-corridor"),
      ),
    ).toBe(true);
    await expectNoA11yViolations(page, "cross-section");

    // Pointing at the chart reads it out
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(panel.locator(".profile-readout")).toContainText(" km · ");

    // Escape closes it, and takes the corridor off the map
    await page.mouse.move(1, 1);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(control).toHaveAttribute("aria-pressed", "false");
    expect(
      await page.evaluate(
        () => !!window.mapApp!.map!.getLayer("cross-section-corridor"),
      ),
    ).toBe(false);
  });

  test("the keyboard places the ends at the map centre", async ({ page }) => {
    const found = await findSegmentFarFromAirports(page);
    expect(found).not.toBeNull();
    const [lat, lon] = found!.coord as [number, number];

    await page.locator("#tools-menu summary").click();
    const control = page.locator("#cross-section-btn");
    await control.focus();
    await page.keyboard.press("Enter");
    const place = page.locator("#cross-section .section-place-btn");
    await expect(place).toBeFocused();
    await expect(place).toHaveText("Set A at the map centre");

    await setView(page, [lat - 0.005, lon], 13);
    await page.keyboard.press("Enter");
    await expect(place).toHaveText("Set B at the map centre");
    await setView(page, [lat + 0.005, lon], 13);
    await page.keyboard.press("Enter");

    await expect(page.locator("#cross-section .section-plot")).toHaveAttribute(
      "aria-label",
      /^Cross-section: /,
    );
    await expect(page.locator(".section-handle")).toHaveCount(2);
    // The button that placed B is gone, and focus is on the one in its place
    await expect(
      page.locator("#cross-section .section-btn[aria-label='Draw a new line']"),
    ).toBeFocused();
  });

  test("the link carries the line, and opens the tool on it", async ({
    page,
  }) => {
    const found = await findSegmentFarFromAirports(page);
    expect(found).not.toBeNull();
    const [a, b] = await lineAcross(page, found!.coord);
    await page.locator("#tools-menu summary").click();
    await page.locator("#cross-section-btn").click();
    // The tool is fetched on the first use: a click before it listens is
    // one on the map
    await expect(page.locator("#cross-section .section-hint")).toContainText(
      "two points",
    );
    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);
    const plot = page.locator("#cross-section .section-plot");
    await expect(plot).toHaveAttribute("aria-label", /^Cross-section: /);

    // lat,lng of A, then of B
    await expect
      .poll(() => new URL(page.url()).searchParams.get("x"))
      .toMatch(/^-?[\d.]+(,-?[\d.]+){3}$/);
    await gotoApp(page, new URL(page.url()).search);

    // Drawn, not waiting for its first point
    await expect(page.locator("#cross-section")).toBeVisible();
    await expect(plot).toHaveAttribute("aria-label", /^Cross-section: /);
    await expect(page.locator(".section-handle")).toHaveCount(2);

    // Closed, the link has no line
    await page
      .locator(
        "#cross-section .section-btn[aria-label='Close the cross-section']",
      )
      .focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("#tools-menu summary")).toBeFocused();
    await expect
      .poll(() => new URL(page.url()).searchParams.has("x"))
      .toBe(false);
  });
});

test("an Escape in a select of the cross-section keeps its line in the phone layout", async ({
  page,
}) => {
  // A narrow window with a keyboard, where the browser's Back closes the
  // tool and takes every Escape the page does not prevent
  await page.setViewportSize({ width: 700, height: 900 });
  await gotoApp(page);
  const [lat, lon] = (await findSegmentFarFromAirports(page))!.coord as [
    number,
    number,
  ];
  await page.evaluate(
    ([lat, lon]) => {
      const app = window.mapApp!;
      app.crossSectionLine = `${lat - 0.05},${lon},${lat + 0.05},${lon}`;
      app.toggleCrossSection();
    },
    [lat, lon] as const,
  );
  const panel = page.locator("#cross-section");
  await expect(panel.locator(".section-plot")).toBeVisible();
  const line = await page.evaluate(() => window.mapApp!.crossSectionLine);

  const width = panel.locator("select").first();
  await width.focus();
  await page.keyboard.press("Escape");
  // A key that closes the tool does so before the next one is handled
  await page.keyboard.press("Tab");
  await expect(panel).toBeVisible();
  await expect(panel.locator("select").last()).toBeFocused();
  expect(await page.evaluate(() => window.mapApp!.crossSectionLine)).toBe(line);

  // Off its fields, Escape still closes the tool
  await panel.getByRole("button", { name: "Draw a new line" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("a line drawn low on a phone held sideways stays in sight @desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 932, height: 370 });
  await gotoApp(page);
  await page.evaluate(() => {
    window.mapApp!.toggleCrossSection();
  });
  const panel = page.locator("#cross-section");
  await expect(panel.locator(".section-hint")).toBeVisible();
  const top = (await panel.boundingBox())!.y;

  // Just above the panel, which grows over it with the chart
  await page.mouse.click(280, top - 16);
  await page.mouse.click(560, top - 30);

  await expect(panel.locator(".section-plot")).toBeVisible();
  const handles = page.locator(".section-handle");
  await expect(handles).toHaveCount(2);
  for (const handle of await handles.all()) await handle.click({ trial: true });
  const grown = (await panel.boundingBox())!.y;
  expect(grown).toBeLessThan(top);
  for (const handle of await handles.all()) {
    const box = (await handle.boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThan(grown);
  }
});

test("its controls stay in the window at 400% zoom @desktop", async ({
  page,
}) => {
  // A window of 1280 x 1024 at 400%, the size of the WCAG's reflow
  await page.setViewportSize({ width: 320, height: 256 });
  await gotoApp(page);
  const line = (await findSegmentFarFromAirports(page))!.coord;
  await page.evaluate(([lat, lon]) => {
    const app = window.mapApp!;
    app.crossSectionLine = `${lat! - 0.05},${lon},${lat! + 0.05},${lon}`;
    app.toggleCrossSection();
  }, line);
  const panel = page.locator("#cross-section");
  const plot = panel.locator(".section-plot");
  await expect(plot).toBeVisible();

  // The wrapped row made the panel taller than the room above the bar, and
  // all of it but the close button ran off the top of the window
  const controls = panel.locator(".section-bar select, .section-bar button");
  await expect(controls).toHaveCount(4);
  for (const size of [
    { width: 320, height: 256 },
    { width: 320, height: 290 },
    { width: 480, height: 270 },
  ]) {
    await page.setViewportSize(size);
    for (const control of await controls.all()) {
      await expect(control).toBeInViewport({ ratio: 1 });
      await control.click({ trial: true });
    }
  }

  // The rest of the panel scrolls into it
  await page.setViewportSize({ width: 320, height: 256 });
  await panel.locator(".profile-axis").scrollIntoViewIfNeeded();
  await expect(plot).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  // Back to its controls from the keyboard, each in sight as it is focused
  await controls.first().focus();
  for (const control of await controls.all()) {
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
  }
});

test.describe("Cross-section on a tablet", () => {
  test.use({ hasTouch: true });

  test("its controls fit into the panel beside the statistics @desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoApp(page);
    const line = (await findSegmentFarFromAirports(page))!.coord;
    await page.evaluate(([lat, lon]) => {
      const app = window.mapApp!;
      app.statsPanelVisible = true;
      app.crossSectionLine = `${lat! - 0.05},${lon},${lat! + 0.05},${lon}`;
      app.toggleCrossSection();
    }, line);
    const panel = page.locator("#cross-section");
    await expect(panel.locator(".section-plot")).toBeVisible();

    // The row hung out over the panel's right edge, and its last button lay
    // under the empty part of the column beside it
    for (const size of [
      { width: 768, height: 1024 },
      { width: 820, height: 1180 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(size);
      const row = panel.locator(".section-bar");
      expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0,
      );
    }
    await panel.getByRole("button", { name: "Close" }).tap();
    await expect(panel).toBeHidden();
  });

  test("the empty part of a column leaves a press to the map @desktop", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoApp(page);
    await page.evaluate(() => {
      window.mapApp!.statsPanelVisible = true;
    });
    await expect(page.locator("#stats-rail")).toBeVisible();
    const column = (await page.locator("#right-buttons").boundingBox())!;
    const layers = (await page.locator("#layers-disclosure").boundingBox())!;
    // Beside the icons, which are narrower than the filters above them
    expect(layers.x - column.x).toBeGreaterThan(40);
    expect(
      await page.evaluate(
        ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("#map"),
        [column.x + 20, layers.y + 10],
      ),
    ).toBe(true);
  });
});

/**
 * Crossing the mobile breakpoint in a real browser.
 *
 * Every other spec runs at one fixed viewport, so the bar's mount and
 * unmount are only ever proven in jsdom. A rotation, a window resize on a
 * small laptop or a desktop browser at a narrow width all cross 768px with
 * the page already running, and the columns the bar stands in for have to
 * come back working when it leaves.
 *
 * The interesting case is a resize while something else is holding the
 * chrome hidden: Wrapped and the image export both hide the control groups
 * for the duration, so the bar's idea of what `display` they had is only
 * correct when it happens to mount first.
 */
import { test, expect, type Page } from "./fixtures";
import { gotoApp, MOBILE_BAR_BREAKPOINT_PX, waitForAppReady } from "./helpers";

const BREAKPOINT_PX = MOBILE_BAR_BREAKPOINT_PX;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 720 };
/** A phone held sideways: wide enough for the columns, too short for them */
const SIDEWAYS = { width: 844, height: 390 };
/** The tallest viewport the phone layout takes, whatever its width */
const PHONE_MAX_HEIGHT_PX = 480;

/** Resize and wait until the bar has caught up with the new size */
async function resizeTo(
  page: Page,
  size: { width: number; height: number },
): Promise<void> {
  await page.setViewportSize(size);
  await expect(page.locator("#mobile-bar")).toHaveCount(
    size.width < BREAKPOINT_PX || size.height <= PHONE_MAX_HEIGHT_PX ? 1 : 0,
  );
}

/** Both control columns are on screen and reachable */
async function expectColumnsUsable(page: Page): Promise<void> {
  const left = page.locator("#left-buttons");
  const right = page.locator("#right-buttons");
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  // `hidden` is what takes them out of the tab order while the bar is up
  await expect(left).not.toHaveAttribute("hidden", /.*/);
  await expect(right).not.toHaveAttribute("hidden", /.*/);

  // Visible is not the same as working: drive a control in each column
  const heatmap = page.locator("#heatmap-btn");
  const pressed = (await heatmap.getAttribute("aria-pressed")) === "true";
  await heatmap.click();
  await expect(heatmap).toHaveAttribute("aria-pressed", String(!pressed));
  await heatmap.click();
  await expect(heatmap).toHaveAttribute("aria-pressed", String(pressed));

  await expect(page.locator("#stats-btn")).toBeEnabled();
}

/** Neither column may show through while the bar is standing in for them */
async function expectColumnsReplaced(page: Page): Promise<void> {
  await expect(page.locator("#mobile-bar")).toBeVisible();
  await expect(page.locator("#left-buttons")).toBeHidden();
  await expect(page.locator("#right-buttons")).toBeHidden();
}

test.describe("Mobile breakpoint", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await gotoApp(page);
  });

  test("the bar mounts and unmounts as the viewport crosses 768px", async ({
    page,
  }) => {
    await expect(page.locator("#mobile-bar")).toHaveCount(0);
    await expectColumnsUsable(page);

    await resizeTo(page, PHONE);

    await expectColumnsReplaced(page);
    await expect(page.locator(".mobile-tab")).toHaveCount(5);

    await resizeTo(page, DESKTOP);

    await expect(page.locator("#mobile-sheet")).toHaveCount(0);
    await expectColumnsUsable(page);

    // And back again, so the second mount is not a special case
    await resizeTo(page, PHONE);
    await expectColumnsReplaced(page);
    await resizeTo(page, DESKTOP);
    await expectColumnsUsable(page);
  });

  test("the columns come back after Wrapped was opened below the breakpoint", async ({
    page,
  }) => {
    await resizeTo(page, PHONE);
    await expectColumnsReplaced(page);

    // Wrapped hides the control chrome for as long as it is showing, so
    // the columns are already display:none when the bar leaves
    await page.locator("#mobile-tab-wrapped").click();
    await expect(page.locator("#wrapped-modal")).toBeVisible();

    await resizeTo(page, DESKTOP);

    await page.locator("#wrapped-modal .close-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeHidden();

    await expectColumnsUsable(page);
  });

  test("the columns come back after Wrapped was opened above the breakpoint", async ({
    page,
  }) => {
    await page.locator("#wrapped-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeVisible();

    // The bar mounts while the chrome is already hidden by Wrapped
    await resizeTo(page, PHONE);
    await expect(page.locator("#left-buttons")).toBeHidden();
    await expect(page.locator("#right-buttons")).toBeHidden();

    await page.locator("#wrapped-modal .close-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeHidden();

    // Closing Wrapped must not put the columns back next to the bar
    await expectColumnsReplaced(page);

    await resizeTo(page, DESKTOP);

    await expectColumnsUsable(page);
  });

  test("a reload at the new width agrees with the resized page", async ({
    page,
  }) => {
    await resizeTo(page, PHONE);
    await expectColumnsReplaced(page);

    await page.reload();
    await waitForAppReady(page);

    await expectColumnsReplaced(page);

    await resizeTo(page, DESKTOP);
    await expectColumnsUsable(page);
  });

  test("the mobile bar cannot reach into an already open Wrapped dialog", async ({
    page,
  }) => {
    // The dialog makes the page behind it inert when it opens. Crossing the
    // breakpoint mounts the bar afterwards, and its five tabs used to join the
    // dialog's tab cycle and stay operable behind the modal.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#wrapped-btn").click();
    await expect(page.locator("#wrapped-modal")).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#mobile-bar")).toHaveCount(1);

    await expect(page.locator("#mobile-bar")).toHaveAttribute("inert", "");
    const focusable = await page.evaluate(() =>
      ["mobile-tab-layers", "mobile-tab-stats", "mobile-tab-more"].map((id) => {
        const el = document.getElementById(id);
        if (!el) return "absent";
        el.focus();
        return document.activeElement === el;
      }),
    );
    expect(focusable).toEqual([false, false, false]);

    await page.keyboard.press("Escape");
    await expect(page.locator("#wrapped-modal")).toBeHidden();
    // And the bar is handed back once the dialog closes
    await expect(page.locator("#mobile-bar")).not.toHaveAttribute("inert", "");
    await page.locator("#mobile-tab-layers").click();
    await expect(page.locator("#mobile-sheet")).toBeVisible();
  });

  test("a phone held sideways gets the phone layout", async ({ page }) => {
    await waitForAppReady(page);
    await resizeTo(page, SIDEWAYS);
    await expectColumnsReplaced(page);

    await resizeTo(page, DESKTOP);
    await expectColumnsUsable(page);
  });

  /**
   * Above the breakpoint but shorter than the control columns: a short
   * laptop window or a split screen. A phone held sideways, or 400% browser
   * zoom, which WCAG 1.4.10 puts at 320x256 CSS pixels, gets the phone
   * layout instead (see the test above).
   *
   * The columns are fixed, so the page cannot scroll them into view and they
   * have to scroll themselves. They carry `max-height` and `overflow-y: auto`
   * for it, which did nothing for a long time: the groups inside shrank to
   * fit instead of overflowing, and their own `overflow: hidden` clipped the
   * rows that no longer fitted. The column then had nothing to scroll and the
   * last control was drawn off screen with no way to reach it.
   */
  test("every control stays reachable in a viewport shorter than the column", async ({
    page,
  }) => {
    await gotoApp(page);
    await waitForAppReady(page);

    const column = page.locator("#right-buttons");
    await expect(column).toBeVisible();

    // At the shortest desktop height the compact layout stacks the
    // filter, layer and camera controls into one scrollable column.
    const height = PHONE_MAX_HEIGHT_PX + 1;
    await page.setViewportSize({ width: 1280, height });

    await expect
      .poll(() => column.evaluate((el) => el.scrollHeight > el.clientHeight), {
        message: "the column has to scroll to what it cannot show",
      })
      .toBe(true);

    // Whatever the build put last in the column is what fell off the bottom
    const last = column.locator(".control-row:visible").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    // Actionability: visible, stable and not covered by anything
    await last.click();
  });

  test("a control beside the open statistics takes a click up to its edge", async ({
    page,
  }) => {
    // The buttons are narrow there, and the row around them was not
    await page.setViewportSize({ width: 1024, height: 768 });
    await gotoApp(page);
    await page.locator("#stats-btn").click();
    await expect(page.locator("#stats-rail")).toBeVisible();
    const globe = page.locator("#globe-btn");
    await expect(globe).toHaveAttribute("aria-pressed", "false");
    const row = page.locator(".control-row", { has: globe });
    await row.click({ position: { x: 4, y: 10 } });
    await expect(globe).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("A control column shorter than its folded groups", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 1000, height: PHONE_MAX_HEIGHT_PX + 2 },
  });

  test("says that there is more below once Layers unfolds again", async ({
    page,
  }) => {
    await gotoApp(page);
    const column = page.locator("#right-buttons");
    const layers = page.locator("#layers-disclosure");
    await layers.tap();
    await expect(layers).toHaveAttribute("aria-expanded", "false");
    await column.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(column).toHaveClass(/is-at-end/);

    // The column is as tall as before, and only its content grows: no scroll
    // and no resize of its own says so
    await layers.press("Enter");
    await expect(layers).toHaveAttribute("aria-expanded", "true");
    await expect(column).not.toHaveClass(/is-at-end/);
  });
});

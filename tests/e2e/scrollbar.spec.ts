/**
 * The scrollbar of a control column, dragged with the mouse. Playwright
 * hides the scrollbars of the page (--hide-scrollbars), so no other spec
 * can press one, and a browser that shows them is a browser of its own:
 * hence the file.
 */
import { test, expect } from "./fixtures";
import { gotoApp } from "./helpers";
import { getCenter } from "./map";

test.use({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({
        ...launchOptions,
        ignoreDefaultArgs: ["--hide-scrollbars"],
      });
    },
    { scope: "worker" },
  ],
});

test("a column taller than its room scrolls by its scrollbar, and the map stays", async ({
  page,
}) => {
  // As low as a laptop's window at 125 %: the column lets presses beside its
  // groups through, and with them went those on its scrollbar
  await page.setViewportSize({ width: 1000, height: 520 });
  await gotoApp(page);
  const column = page.locator("#right-buttons");
  const box = (await column.boundingBox())!;
  const bar = await column.evaluate(
    (el) => (el as HTMLElement).offsetWidth - el.clientWidth,
  );
  expect(bar, "the browser shows a scrollbar").toBeGreaterThan(0);
  // The scrollbar took its width from the names: "Groundspe..."
  expect(
    await column
      .locator(".control-label")
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.scrollWidth > label.clientWidth)
          .map((label) => label.textContent),
      ),
    "labels cut short",
  ).toEqual([]);
  const before = await getCenter(page);

  const x = box.x + box.width - bar / 2;
  const scrollTop = () => column.evaluate((el) => el.scrollTop);
  /** Press on the thumb at `from` and drag it by `by` */
  async function drag(from: number, by: number): Promise<void> {
    await page.mouse.move(x, from);
    await page.mouse.down();
    await page.mouse.move(x, from + by, { steps: 5 });
    await page.mouse.up();
  }

  await drag(box.y + 40, 150);
  const end = await column.evaluate((el) => el.scrollHeight - el.clientHeight);
  await expect.poll(scrollTop).toBeGreaterThanOrEqual(end - 1);
  // And back up from the end, where the fade is gone
  await drag(box.y + box.height - 40, -150);
  await expect.poll(scrollTop).toBe(0);
  expect(await getCenter(page)).toEqual(before);
});

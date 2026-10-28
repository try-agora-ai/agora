import { expect, type Locator, test } from "@playwright/test";

/** Reads the real sidebar's geometry and color, as in consist.md, and keeps its viewport proof. */
export async function expectRoomMark(row: Locator, label: string, color: string, screenshot: string) {
  await row.page().setViewportSize({ width: 1440, height: 900 });
  const mark = row.getByRole("img", { name: label, exact: true });
  await expect(mark).toBeVisible();
  await expect(row.getByRole("img")).toHaveCount(1);
  expect(
    await mark.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { width: bounds.width, height: bounds.height, color: getComputedStyle(element).color };
    }),
  ).toEqual({ width: 16, height: 16, color });
  await row.page().screenshot({ path: test.info().outputPath(screenshot) });
}

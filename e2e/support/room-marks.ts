import { expect, type Locator, test } from "@playwright/test";

// fails if: a working or approval dot loses its fill, its size, or its visibility. #1310: the sidebar reads the
// interface role, a step of 4.5 px: size-2 is 9 px and a mark's size-4 is 18.
export async function expectRoomDot(mark: Locator, color: string) {
  const dot = mark.locator("span");
  await expect(dot).toBeVisible();
  await expect(dot).toHaveCSS("width", "9px");
  await expect(dot).toHaveCSS("height", "9px");
  await expect(dot).toHaveCSS("background-color", color);
}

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
  ).toEqual({ width: 18, height: 18, color });
  await row.page().screenshot({ path: test.info().outputPath(screenshot) });
}

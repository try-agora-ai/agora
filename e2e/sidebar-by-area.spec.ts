import { expect, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// fails if: a sidebar ignores the 1180 px breakpoint, shrinks in flex, or has unequal area segments.
test("the approved sidebar widths and equal area segments apply in every area", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  await expect(sidebar).toBeVisible();
  for (const [viewport, width] of [
    [1440, 272],
    [1181, 272],
    [1180, 224],
    [1100, 224],
  ] as const) {
    await page.setViewportSize({ width: viewport, height: 900 });
    for (const area of ["Work", "Library", "Manage"]) {
      await sidebar.getByRole("button", { name: area, exact: true }).click();
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      const buttons = [
        sidebar.getByRole("button", { name: "Work", exact: true }),
        sidebar.getByRole("button", { name: "Library", exact: true }),
        sidebar.getByRole("button", { name: "Manage", exact: true }),
      ];
      for (const button of buttons) await expect(button.locator("span")).toHaveCSS("font-size", "11px");
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveCSS(
        "background-color",
        "oklch(0.318291 0.00910696 159.345)",
      );
      const currentLink = sidebar.locator('a[aria-current="page"]');
      if (area !== "Work") {
        await expect(currentLink).toHaveCSS("background-color", "oklch(0.318291 0.00910696 159.345)");
        await expect(currentLink).toHaveCSS("box-shadow", "rgb(36, 92, 255) 2px 0px 0px 0px inset");
      }
      await expect(sidebar.locator('[data-slot="sidebar-separator"]')).toHaveCount(area === "Library" ? 1 : 0);
      for (const link of await sidebar.locator('[data-slot="sidebar-content"] a').all()) {
        await expect(link).toHaveCSS("gap", "12px");
        await expect(link).toHaveCSS(
          "font-weight",
          (await link.getAttribute("aria-current")) === "page" ? "500" : "400",
        );
      }
      const bounds = await Promise.all(buttons.map((button) => button.boundingBox()));
      expect(bounds.every((box) => box !== null)).toBe(true);
      expect(
        Math.max(...bounds.map((box) => box?.width ?? 0)) - Math.min(...bounds.map((box) => box?.width ?? 0)),
      ).toBeLessThan(1);
    }
  }
});

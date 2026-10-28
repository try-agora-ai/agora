import { expect, test } from "@playwright/test";
import { openSidebarArea, openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// fails if: a sidebar ignores the breakpoint or equal segments, or an active Room loses its subtle fill and marker.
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
    for (const area of ["Work", "Library", "Manage"] as const) {
      await openSidebarArea(page, area);
      if (area === "Work") {
        const room = sidebar.locator('a[href^="/rooms/"]').first();
        await openSidebarPage(page, "Work", { href: (await room.getAttribute("href")) ?? "" });
        await expect(room).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("log", { name: "Conversation" })).toBeVisible();
      }
      await page.mouse.move(1000, 850);
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      await expect(sidebar).toHaveCSS("background-color", "rgb(32, 37, 34)");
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
      await expect(currentLink).toHaveCount(1);
      await expect(sidebar.locator('a[data-active="true"]')).toHaveCount(1);
      await expect(currentLink).toHaveCSS("background-color", "oklch(0.318291 0.00910696 159.345)");
      await expect(currentLink).not.toHaveCSS("background-color", "rgb(36, 92, 255)");
      await expect(currentLink).toHaveCSS("font-weight", "500");
      await expect(currentLink).toHaveCSS("box-shadow", "rgb(36, 92, 255) 2px 0px 0px 0px inset");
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

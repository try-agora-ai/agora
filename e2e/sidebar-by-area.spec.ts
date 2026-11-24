import { expect, test } from "@playwright/test";
import { openSidebarArea, openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// fails if: a sidebar ignores the breakpoint or named areas, or an active Room loses its subtle fill and marker.
test("the compact sidebar widths and named areas apply in every area", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  await expect(sidebar).toBeVisible();
  // #1310: the sidebar reads the interface role, whose spacing unit is 4.5 px: w-64 is 288 px, w-14 63, gap-3 13.5.
  for (const [viewport, width] of [
    [1440, 288],
    [1180, 288],
    [1179, 288],
    [1100, 288],
  ] as const) {
    await page.setViewportSize({ width: viewport, height: 900 });
    for (const area of ["Work", "Library", "Manage"] as const) {
      await openSidebarArea(page, area);
      if (area === "Work") {
        const room = sidebar.locator('a[href^="/rooms/"]').first();
        await openSidebarPage(page, "Work", { href: (await room.getAttribute("href")) ?? "" });
        await expect(room).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("log", { name: "Conversation" })).toBeVisible();
      } else {
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: area === "Library" ? "Agents" : "People",
            exact: true,
          }),
        ).toBeVisible();
      }
      await page.mouse.move(1000, 850);
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      await expect(sidebar).toHaveCSS("background-color", "rgb(243, 244, 241)");
      const selector = sidebar.getByRole("button", { name: area, exact: true });
      await expect(selector).toHaveText(area);
      await expect(selector).toHaveAttribute("aria-haspopup", "menu");
      await expect(selector).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(selector).toHaveAttribute("aria-expanded", "false");
      await selector.click();
      await expect(selector).toHaveAttribute("aria-expanded", "true");
      const menu = page.getByRole("menu", { name: "Workspace areas" });
      for (const name of ["Work", "Library", "Manage"])
        await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(selector).toBeFocused();
      const currentLink = sidebar.locator('a[aria-current="page"]');
      await expect(currentLink).toHaveCount(1);
      await expect(sidebar.locator('a[data-active="true"]')).toHaveCount(1);
      await expect(currentLink).toHaveCSS("background-color", "rgb(225, 229, 220)");
      await expect(currentLink).not.toHaveCSS("background-color", "rgb(36, 92, 255)");
      await expect(currentLink).toHaveCSS("font-weight", "500");
      await expect(currentLink).toHaveCSS("box-shadow", "none");
      await expect(sidebar.locator('[data-slot="sidebar-separator"]')).toHaveCount(area === "Library" ? 1 : 0);
      for (const link of await sidebar.locator('[data-slot="sidebar-content"] a').all()) {
        // The gap spaces an icon from its label; a Collection's link under Library (e15f061c) is its name alone.
        if ((await link.locator("svg").count()) > 0) await expect(link).toHaveCSS("gap", "13.5px");
        await expect(link).toHaveCSS(
          "font-weight",
          (await link.getAttribute("aria-current")) === "page" ? "500" : "400",
        );
      }
      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await expect(sidebar).toHaveCSS("width", "63px");
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveText("");
      await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      await expect(currentLink).toHaveAttribute("aria-current", "page");
    }
  }
});

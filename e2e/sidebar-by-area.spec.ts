import { expect, test } from "@playwright/test";
import { openSidebarArea, openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// fails if: a sidebar ignores the breakpoint or named areas, or an active Room loses its subtle fill and marker.
test("the compact sidebar widths and named areas apply in every area", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  await expect(sidebar).toBeVisible();
  for (const [viewport, width] of [
    [1440, 256],
    [1180, 256],
    [1179, 224],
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
      for (const name of ["Work", "Library", "Manage"]) {
        const button = sidebar.getByRole("button", { name, exact: true });
        await expect(button).toHaveText(name);
        await expect(button.locator("span")).toHaveCSS("font-size", "12px");
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      }
      await expect(sidebar.getByRole("button", { name: area, exact: true }).locator("span")).toHaveCSS(
        "text-decoration-line",
        "underline",
      );
      const currentLink = sidebar.locator('a[aria-current="page"]');
      await expect(currentLink).toHaveCount(1);
      await expect(sidebar.locator('a[data-active="true"]')).toHaveCount(1);
      await expect(currentLink).toHaveCSS("background-color", "rgb(45, 52, 48)");
      await expect(currentLink).not.toHaveCSS("background-color", "rgb(36, 92, 255)");
      await expect(currentLink).toHaveCSS("font-weight", "500");
      await expect(currentLink).toHaveCSS("box-shadow", "none");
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
      expect(bounds.every((box) => box?.y === bounds[0]?.y)).toBe(true);
      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await expect(sidebar).toHaveCSS("width", "56px");
      await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveText("");
      await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      await expect(currentLink).toHaveAttribute("aria-current", "page");
    }
  }
});

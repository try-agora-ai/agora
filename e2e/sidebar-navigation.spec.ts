import { expect, test } from "@playwright/test";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// fails if: journeys still look for Owner setup pages among the everyday Library links.
test("an Owner navigates between areas and opens both Setup pages from the sidebar", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  let roomPath = "";
  for (const [area, destination, heading, path] of [
    ["Library", "Connections", "Connections", "/library/connections"],
    ["Library", "Tools", "Tools", "/library/tools"],
    ["Library", "Collections", "Collections", "/library/collections"],
    ["Manage", "All Rooms", "All rooms", "/manage/rooms"],
    ["Manage", "Runs", "Runs", "/manage/runs"],
    ["Work", "Launch plan", "Launch plan", null],
    ["Library", "Connections", "Connections", "/library/connections"],
  ] as const) {
    await openSidebarPage(page, area, destination);
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
    if (path !== null) expect(new URL(page.url()).pathname).toBe(path);
    await expect(sidebar.getByRole("button", { name: area, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(sidebar.locator('a[aria-current="page"]')).toHaveCount(1);
    if (area === "Work") roomPath = new URL(page.url()).pathname;
  }
  expect(roomPath).toMatch(/^\/rooms\/room_/);
  await openSidebarPage(page, "Work", { href: roomPath });
  expect(new URL(page.url()).pathname).toBe(roomPath);
  await expect(page.getByRole("heading", { level: 1, name: "Launch plan", exact: true })).toBeVisible();
});

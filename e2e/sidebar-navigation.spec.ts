import { expect, test } from "@playwright/test";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// fails if: the Owner's Library loses a destination or its Knowledge group, or a sidebar page is not reached (#944).
test("an Owner navigates between areas and opens the Library's Owner and Knowledge pages from the sidebar", async ({
  page,
}) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  let roomPath = "";
  for (const [area, destination, heading, path] of [
    ["Library", "Connections", "Connections", "/library/connections"],
    ["Library", "Tools", "Tools", "/library/tools"],
    ["Library", "Skills", "Skills", "/library/skills"],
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
  // Back retraces the moves: Connections, then Agents (where choosing Library lands), then the Room.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Agents", exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/library/agents");
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Launch plan", exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(roomPath);
  // #944: the Owner's Library in its order; the Collections' tree sits between Collections and Connections.
  await openSidebarPage(page, "Library", "Agents");
  const pages = /^(Agents|Skills|Tools|Collections|Connections)$/;
  await expect(
    sidebar.getByRole("list", { name: "Library", exact: true }).getByRole("link", { name: pages }),
  ).toHaveText(["Agents", "Skills", "Tools", "Collections", "Connections"]);
  await expect(
    sidebar.getByRole("list", { name: "Knowledge", exact: true }).getByRole("link", { name: pages }),
  ).toHaveText(["Collections", "Connections"]);
  await expect(
    sidebar
      .getByRole("list", { name: "Open to everyone", exact: true })
      .getByRole("link", { name: "Company", exact: true }),
  ).toBeVisible();
  await openSidebarPage(page, "Work", { href: roomPath });
  expect(new URL(page.url()).pathname).toBe(roomPath);
  await expect(page.getByRole("heading", { level: 1, name: "Launch plan", exact: true })).toBeVisible();
});

import { expect, type Page } from "@playwright/test";

type Area = "Work" | "Library" | "Manage";

/** Does not wait for area content: chunk-loading journeys need to inspect the shell while it loads. */
export async function openSidebarArea(page: Page, area: Area) {
  const expand = page.getByRole("button", { name: "Expand sidebar", exact: true });
  if (await expand.isVisible()) await expand.click();
  const button = page
    .getByRole("navigation", { name: "Sidebar" })
    .getByRole("button", { name: /^(Work|Library|Manage)$/ });
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-label")) !== area) {
    await button.click();
    await page
      .getByRole("menu", { name: "Workspace areas" })
      .getByRole("menuitem", { name: area, exact: true })
      .click();
  }
}

/** Setup lives inside Library, but has its own Owner-only list (#416). */
export async function openSidebarPage(page: Page, area: Area, destination: string | { href: string }) {
  await openSidebarArea(page, area);
  const group =
    area === "Work"
      ? "Rooms"
      : area === "Library" && (destination === "Connections" || destination === "Tools" || destination === "Skills")
        ? "Setup"
        : area;
  if (group === "Setup") {
    const setup = page.getByRole("button", { name: "Setup", exact: true });
    if ((await setup.getAttribute("aria-expanded")) === "false") await setup.click();
  }
  const list = page.getByRole("navigation", { name: "Sidebar" }).getByRole("list", { name: group, exact: true });
  // Room names can carry unread/mention/access badges in their accessible name.
  const link =
    typeof destination === "string"
      ? list.getByRole("link", { name: destination, exact: area !== "Work" })
      : list.locator(`a[href="${destination.href}"]`);
  await expect(link).toBeVisible();
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
}

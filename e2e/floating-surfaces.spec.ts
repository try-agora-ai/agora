import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { createRoom, test } from "./support/collaboration.ts";

// #716: what floats over a page is in the sidebar's warm palette, #202522 with #f3eee4, and passes WCAG 2 AA there;
// the page under it stays light.

const WARM = "rgb(32, 37, 34)";

/** The surface's own background, and axe's WCAG 2 A and AA rules on what it holds. */
async function warmAndAccessible(page: Page, surface: Locator, selector: string) {
  await expect(surface).toBeVisible();
  await expect(surface).toHaveCSS("background-color", WARM);
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(
    violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`),
  ).toEqual([]);
}

// fails if: a dialog, a menu, the mention list or a tip is drawn light over the page, any of them fails WCAG 2 AA on
// the warm surface, the focus does not show on it, or the page turns dark with them
test("dialogs, confirmations, menus, the mention list and tips are warm and pass WCAG 2 AA, over a light page", async ({
  signIn,
}) => {
  const helena = await signIn("Helena Prado");
  const page = helena.page;
  await page.goto("/");
  const room = `Warm ${Date.now()}`;
  await createRoom(page, room);
  await expect(page.getByRole("main")).toHaveCSS("background-color", "rgb(255, 255, 255)");

  // The mention list, over the Room.
  const message = page.getByRole("textbox", { name: "Message" });
  await message.pressSequentially("@");
  await warmAndAccessible(page, page.locator('[data-surface="floating"]'), '[data-surface="floating"]');
  await message.press("Escape");
  await message.fill("");

  // A tip of the composer's actions.
  await page.getByRole("button", { name: "Mention someone" }).hover();
  await warmAndAccessible(page, page.getByRole("tooltip"), '[data-slot="tooltip-content"]');

  // The profile's menu.
  await page
    .getByRole("button", { name: /Helena Prado/ })
    .last()
    .click();
  await warmAndAccessible(page, page.getByRole("menu"), '[data-slot="dropdown-menu-content"]');
  await page.keyboard.press("Escape");

  // The confirmation of archiving a Room, from All rooms' row menu.
  await page.goto("/manage/rooms");
  await page
    .getByRole("main")
    .getByRole("button", { name: `Actions for ${room}` })
    .click();
  await warmAndAccessible(page, page.getByRole("menu"), '[data-slot="dropdown-menu-content"]');
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await warmAndAccessible(page, page.getByRole("alertdialog"), '[role="alertdialog"]');
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();

  // Add tools and Configure, a dialog over another; the focus shows on the warm surface.
  await page.goto("/library/tools");
  await page.getByRole("button", { name: "Add tool" }).first().click();
  const add = page.getByRole("dialog", { name: "Add tools" });
  await expect(add.getByRole("listitem", { name: "Linear" })).toBeVisible();
  await warmAndAccessible(page, add, '[role="dialog"]');
  await add.getByRole("listitem", { name: "Linear" }).getByRole("button").click();
  const configure = page.getByRole("dialog", { name: "Configure Linear" });
  await warmAndAccessible(page, configure, '[role="dialog"]:last-of-type');
  await page.keyboard.press("Tab");
  const focused = configure.locator(":focus-visible");
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveCSS("outline-style", "none");
});

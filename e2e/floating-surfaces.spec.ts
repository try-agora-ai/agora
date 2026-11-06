import { expect, type Locator } from "@playwright/test";
import { createRoom, test } from "./support/collaboration.ts";

// ADR-0095 replaces the exclusive floating palette with the active theme throughout the app.

async function themedSurface(surface: Locator) {
  await expect(surface).toBeVisible();
  for (const [colorScheme, color, pageColor] of [
    ["light", "rgb(255, 255, 255)", "rgb(255, 255, 255)"],
    ["dark", "rgb(48, 55, 50)", "rgb(37, 43, 40)"],
  ] as const) {
    await surface.page().emulateMedia({ colorScheme });
    await expect(surface).toHaveCSS("background-color", color);
    await expect(surface.page().getByRole("main", { includeHidden: true })).toHaveCSS("background-color", pageColor);
  }
  await surface.page().emulateMedia({ colorScheme: "light" });
}

// fails if: a dialog, menu, mention list or tip ignores the active theme, or its keyboard focus is hidden
test("dialogs, confirmations, menus, the mention list and tips follow the active theme", async ({ signIn }) => {
  const helena = await signIn("Helena Prado");
  const page = helena.page;
  await page.goto("/");
  const room = `Warm ${Date.now()}`;
  await createRoom(page, room);
  await expect(page.getByRole("main")).toHaveCSS("background-color", "rgb(255, 255, 255)");

  // The mention list, over the Room.
  const message = page.getByRole("textbox", { name: "Message" });
  await message.pressSequentially("@");
  await themedSurface(page.locator('[data-surface="floating"]'));
  await message.press("Escape");
  await message.fill("");

  // A tip of the composer's actions.
  await page.getByRole("button", { name: "Mention someone" }).hover();
  await themedSurface(page.getByRole("tooltip"));

  // The profile's menu.
  await page
    .getByRole("button", { name: /Helena Prado/ })
    .last()
    .click();
  await themedSurface(page.getByRole("menu"));
  await page.keyboard.press("Escape");

  // The confirmation of archiving a Room, from All rooms' row menu.
  await page.goto("/manage/rooms");
  await page
    .getByRole("main")
    .getByRole("button", { name: `Actions for ${room}` })
    .click();
  await themedSurface(page.getByRole("menu"));
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await themedSurface(page.getByRole("alertdialog"));
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();

  // Add tools and Configure, a dialog over another; the focus shows on the themed surface.
  await page.goto("/library/tools");
  await page.getByRole("button", { name: "Add tool" }).first().click();
  const add = page.getByRole("dialog", { name: "Add tools" });
  await expect(add.getByRole("listitem", { name: "Linear" })).toBeVisible();
  await themedSurface(add);
  await add.getByRole("listitem", { name: "Linear" }).getByRole("button").click();
  const configure = page.getByRole("dialog", { name: "Configure Linear" });
  await themedSurface(configure);
  await page.keyboard.press("Tab");
  const focused = configure.locator(":focus-visible");
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveCSS("outline-style", "none");
});

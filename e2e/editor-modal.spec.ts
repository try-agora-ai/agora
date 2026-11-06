import { expect, type Page } from "@playwright/test";
import { test } from "./support/collaboration.ts";

// #847: editors use 92% of the screen up to 1440 px; below 768 px they keep the whole screen.
// ADR-0095: their surface follows the active theme, over a darkened page.

/** The editor at `path`: its size against the window, its themed surface, and the focus. */
async function themedModal(page: Page, path: string, title: string, capture: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path);
  const editor = page.getByRole("dialog", { name: title });
  await expect(editor.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const shot = test.info().outputPath(`${capture}.png`);
  await page.screenshot({ path: shot });
  await test.info().attach(capture, { path: shot, contentType: "image/png" });

  const box = await editor.boundingBox();
  expect(box && [Math.round(box.width), Math.round(box.height)]).toEqual([1325, 828]);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(async () => Math.round((await editor.boundingBox())?.width ?? 0)).toBe(1440);
  await expect.poll(async () => Math.round((await editor.boundingBox())?.height ?? 0)).toBe(994);
  for (const [colorScheme, color] of [
    ["light", "rgb(255, 255, 255)"],
    ["dark", "rgb(37, 43, 40)"],
  ] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(editor).toHaveCSS("background-color", color);
  }
  await page.keyboard.press("Tab");
  const focused = editor.locator(":focus-visible");
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveCSS("outline-style", "none");

  await page.setViewportSize({ width: 900, height: 900 });
  await editor.getByRole("button", { name: "Hide panel" }).click();
  await expect(editor.getByRole("form", { name: title })).toBeVisible();
  await editor.getByRole("button", { name: "Show panel" }).click();
  await expect(editor.getByRole("tab", { name: "Metis", exact: true })).toBeVisible();
  await expect(editor.getByRole("form", { name: title })).toBeHidden();

  // On a narrow screen the editor keeps the whole of it.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect.poll(async () => (await editor.boundingBox())?.width).toBe(700);
}

// fails if: the agent's editor covers the whole wide screen, ignores the active theme, hides the focus, or does not keep a narrow screen whole
test("the agent's editor is a themed modal of 92% of the screen with a bounded width", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await themedModal(page, "/library/agents/new", "Create new agent", "agent-editor");
});

// fails if: the Skill's editor covers the whole wide screen, ignores the active theme, hides the focus, or does not keep a narrow screen whole
test("the Skill's editor is a themed modal of 92% of the screen with a bounded width", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await themedModal(page, "/library/skills/new", "Create new skill", "skill-editor");
});

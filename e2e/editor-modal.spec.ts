import { expect, type Page } from "@playwright/test";
import { test } from "./support/collaboration.ts";

// #847: the editors of an agent and of a Skill use 92% of the screen up to 1440 px, in the warm palette of what
// floats over a page (#716), over a darkened page; below 768 px they keep the whole screen.

const WARM = "rgb(32, 37, 34)";

/** The editor at `path`: its size against the window, its warm surface, and the focus. */
async function warmModal(page: Page, path: string, title: string, capture: string) {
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
  await expect(editor).toHaveCSS("background-color", WARM);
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

// fails if: the agent's editor covers the whole wide screen, is drawn light, hides the focus, or does not keep a narrow screen whole
test("the agent's editor is a warm modal of 92% of the screen with a bounded width", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await warmModal(page, "/library/agents/new", "Create new agent", "agent-editor");
});

// fails if: the Skill's editor covers the whole wide screen, is drawn light, hides the focus, or does not keep a narrow screen whole
test("the Skill's editor is a warm modal of 92% of the screen with a bounded width", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await warmModal(page, "/library/skills/new", "Create new skill", "skill-editor");
});

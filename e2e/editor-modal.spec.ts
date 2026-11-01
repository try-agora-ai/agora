import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./support/collaboration.ts";

// #812: the editors of an agent and of a Skill are a modal of about 80% of the screen, in the warm palette of what
// floats over a page (#716), over a darkened page; below 768 px they keep the whole screen.

const WARM = "rgb(32, 37, 34)";

/** The editor at `path`: its size against the window, its warm surface, axe's WCAG 2 A and AA rules, and the focus. */
async function warmModal(page: Page, path: string, title: string, capture: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path);
  const editor = page.getByRole("dialog", { name: title });
  await expect(editor.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const shot = test.info().outputPath(`${capture}.png`);
  await page.screenshot({ path: shot });
  await test.info().attach(capture, { path: shot, contentType: "image/png" });

  const box = await editor.boundingBox();
  expect(box && [Math.round((box.width / 1440) * 10), Math.round((box.height / 900) * 10)]).toEqual([8, 8]);
  await expect(editor).toHaveCSS("background-color", WARM);
  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(
    violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`),
  ).toEqual([]);
  await page.keyboard.press("Tab");
  const focused = editor.locator(":focus-visible");
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveCSS("outline-style", "none");

  // On a narrow screen the editor keeps the whole of it.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect.poll(async () => (await editor.boundingBox())?.width).toBe(700);
}

// fails if: the agent's editor covers the whole wide screen, is drawn light, fails WCAG 2 AA on the warm surface,
// hides the focus, or does not keep a narrow screen whole
test("the agent's editor is a warm modal of about 80% of the screen", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await warmModal(page, "/library/agents/new", "Create new agent", "agent-editor");
});

// fails if: the Skill's editor covers the whole wide screen, is drawn light, fails WCAG 2 AA on the warm surface,
// hides the focus, or does not keep a narrow screen whole
test("the Skill's editor is a warm modal of about 80% of the screen", async ({ signIn }) => {
  const { page } = await signIn("Helena Prado");
  await warmModal(page, "/library/skills/new", "Create new skill", "skill-editor");
});

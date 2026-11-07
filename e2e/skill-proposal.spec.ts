import { expect } from "@playwright/test";
import { api, composer, test } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";

const model = new FakeModel();
let worker: Service | undefined;

test.beforeAll(async () => {
  worker = await startRunWorker(await model.start());
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

// fails if: conversation creation sends early, the real run cannot propose, or decisions fail to update another tab
// before another message; the existing editor must preserve the proposal on cancel and create its edited contents.
test("a personal Skill proposal is reviewed, created once, or declined live across tabs", async ({ signIn }) => {
  const person = await signIn("Helena Prado");
  const { page, context } = person;
  const skillName = "Conversation triage";
  const editedName = "Conversation triage, reviewed";
  const skills = async () => {
    const response = await api(person, "GET", "/library/skills");
    expect(response.status()).toBe(200);
    return response.json();
  };
  const before = await skills();
  const modelBefore = model.received;
  await page.goto("/library/skills");
  await page.getByRole("button", { name: "Create skill" }).click();
  await page.getByRole("menuitem", { name: /From conversation/ }).click();
  await expect(composer(page)).toHaveValue("Help me create a new skill");
  expect(model.received).toBe(modelBefore);
  expect(await skills()).toEqual(before);

  const propose = (name: string) => {
    model.willAnswer({
      kind: "tool_call",
      name: "propose_skill",
      args: {
        name,
        toolIds: [],
        description: "Review incoming reports.",
        whenToUse: "When someone reports a bug.",
        instructions: "Read the report, identify the product area and write reproduction steps.",
      },
    });
    model.willAnswer({ kind: "reply", text: "Review the Skill proposal below." });
  };
  propose(skillName);
  await composer(page).press("Enter");
  const card = page.getByRole("region", { name: "Skill proposal" });
  await expect(card.getByText(skillName, { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await skills()).toEqual(before);
  const conversationUrl = page.url();
  const other = await context.newPage();
  await other.goto(conversationUrl);
  const otherCard = other.getByRole("region", { name: "Skill proposal" });
  await expect(otherCard.getByText("Not created")).toBeVisible();

  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("agora:theme", value), theme);
      await page.reload();
      await expect(card.getByText("Not created")).toBeVisible();
      await expect(card.getByRole("button", { name: "Create", exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`proposal-${theme}-${width}.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("form", { name: "Create new skill" });
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(skillName);
  await page.screenshot({ path: test.info().outputPath("proposal-editor.png") });
  await form.getByLabel("Name", { exact: true }).fill(editedName);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const discard = page.getByRole("alertdialog");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(card.getByText("Not created")).toBeVisible();
  expect(await skills()).toEqual(before);

  await card.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(skillName);
  await form.getByLabel("Name", { exact: true }).fill(editedName);
  await page.getByRole("button", { name: "Review configuration" }).click();
  await page.getByRole("button", { name: "Create skill", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/skills\/skill_/);
  await expect(page.getByRole("heading", { name: editedName, exact: true })).toBeVisible();
  await expect(otherCard.getByText("Created", { exact: true })).toBeVisible();
  await expect(otherCard.getByRole("button")).toHaveCount(0);
  await expect(otherCard.getByRole("link", { name: `Open ${editedName}` })).toBeVisible();
  await other.screenshot({ path: test.info().outputPath("proposal-created-other-tab.png") });

  await page.goto("/conversations/new/skill");
  propose("Declined triage");
  await composer(page).press("Enter");
  await expect(card.getByText("Declined triage", { exact: true })).toBeVisible({ timeout: 30_000 });
  await other.goto(page.url());
  await expect(otherCard.getByText("Not created")).toBeVisible();
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(card.getByText("Declined", { exact: true })).toBeVisible();
  await expect(otherCard.getByText("Declined", { exact: true })).toBeVisible();
  await expect(otherCard.getByRole("button")).toHaveCount(0);
  await other.screenshot({ path: test.info().outputPath("proposal-declined-other-tab.png") });
  expect(JSON.stringify(await skills())).not.toContain('"name":"Declined triage"');
});

import { expect } from "@playwright/test";
import { api, test } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";

// #764 (ADR-0083): Metis's tab of the Skill's editor on the real stack: Create skill ▾ With Metis opens it, the question
// goes to the API, the run worker asks the fake model, and the suggestions come back as cards that fill the editor,
// unsaved.

const model = new FakeModel();
let worker: Service | undefined;

test.beforeAll(async () => {
  worker = await startRunWorker(await model.start());
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

const INSTRUCTIONS = "Read the report, find the product area and write the steps to reproduce it.";

// fails if: Create skill ▾ With Metis does not open on Metis, the question does not reach the model through the run
// worker, its suggestions do not come as cards, or Apply does not fill the editor, or saves it
test("Create skill ▾ With Metis asks Metis for a triage skill, and Apply fills the editor without saving", async ({
  signIn,
}) => {
  const helena = await signIn("Helena Prado");
  const { page } = helena;
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = model.received;
  model.willAnswer({
    kind: "reply",
    text: JSON.stringify({
      text: "Here is a start for a triage skill.",
      suggestions: [
        { field: "instructions", value: INSTRUCTIONS },
        { field: "name", value: "Bug triage" },
        { field: "whenToUse", value: "Use when someone reports a bug." },
      ],
    }),
  });

  await page.goto("/library/skills");
  await page.getByRole("button", { name: "Create skill" }).click();
  await page.getByRole("menuitem", { name: "With Metis" }).click();
  await expect(page).toHaveURL(/\/library\/skills\/new$/);
  const metis = page.getByRole("region", { name: "Metis" });
  const box = metis.getByRole("textbox", { name: "Message" });
  await expect(box).toBeFocused();
  await box.fill("A skill that triages bug reports");
  await box.press("Enter");

  await expect(metis.getByText("Here is a start for a triage skill.")).toBeVisible({ timeout: 30_000 });
  expect(model.received).toBe(before + 1);
  await expect(metis.getByRole("listitem", { name: "Suggestion: Instructions" }).getByText(INSTRUCTIONS)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("metis-skill-tab.png") });

  for (const label of ["Instructions", "Name", "When to use"]) {
    await metis
      .getByRole("listitem", { name: `Suggestion: ${label}` })
      .getByRole("button", { name: "Apply" })
      .click();
  }

  const form = page.getByRole("form", { name: "Create new skill" });
  await expect(form.getByLabel("Instructions")).toHaveValue(INSTRUCTIONS);
  await expect(form.getByLabel("Name")).toHaveValue("Bug triage");
  await expect(form.getByLabel("When to use")).toHaveValue("Use when someone reports a bug.");
  await expect(form.getByText("Unsaved changes")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("metis-skill-tab-applied.png") });
  // Nothing was saved: Library → Skills has no Bug triage.
  const skills = await api(helena, "GET", "/library/skills");
  expect(JSON.stringify(await skills.json())).not.toContain('"name":"Bug triage"');
});

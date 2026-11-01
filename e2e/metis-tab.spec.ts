import { expect } from "@playwright/test";
import { api, test } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";

// #762 (ADR-0083): Metis's tab of the agent's editor on the real stack: the question goes to the API, a short workflow
// on the real run worker asks the fake model, and the suggestions come back as cards that fill the form, unsaved.

const model = new FakeModel();
let worker: Service | undefined;

test.beforeAll(async () => {
  worker = await startRunWorker(await model.start());
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

const INSTRUCTIONS = "Answer pricing questions with the Sales playbook. Quote the price list, never guess a price.";

// fails if: Metis's question does not reach the model through the run worker, its suggestions do not come as cards, or
// Apply does not fill the form, or saves it
test("a new agent asks Metis for a pricing agent, and Apply fills the form without saving", async ({ signIn }) => {
  const helena = await signIn("Helena Prado");
  const { page } = helena;
  // The panel shows beside the form on a wide screen, as Dust's.
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = model.received;
  model.willAnswer({
    kind: "reply",
    text: JSON.stringify({
      text: "Here is a start for a pricing agent.",
      suggestions: [
        { field: "instructions", value: INSTRUCTIONS },
        { field: "name", value: "Pricing" },
        { field: "description", value: "Answers pricing questions with the playbook" },
      ],
    }),
  });

  await page.goto("/library/agents/new");
  const metis = page.getByRole("region", { name: "Metis" });
  await expect(page.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  const box = metis.getByRole("textbox", { name: "Message" });
  await expect(box).toBeFocused();
  await box.fill("An agent that answers pricing questions with the playbook");
  await box.press("Enter");

  await expect(metis.getByText("Here is a start for a pricing agent.")).toBeVisible({ timeout: 30_000 });
  expect(model.received).toBe(before + 1);
  const instructions = metis.getByRole("listitem", { name: "Suggestion: Instructions" });
  await expect(instructions.getByText(INSTRUCTIONS)).toBeVisible();
  await test.info().attach("metis-tab", { body: await page.screenshot(), contentType: "image/png" });

  for (const label of ["Instructions", "Name", "Description"]) {
    await metis
      .getByRole("listitem", { name: `Suggestion: ${label}` })
      .getByRole("button", { name: "Apply" })
      .click();
  }

  const form = page.getByRole("form", { name: "Create new agent" });
  await expect(form.getByLabel("Instructions")).toHaveValue(INSTRUCTIONS);
  await expect(form.getByLabel("Name")).toHaveValue("Pricing");
  await expect(form.getByLabel("Description")).toHaveValue("Answers pricing questions with the playbook");
  await expect(form.getByText("Unsaved changes")).toBeVisible();
  await test.info().attach("metis-tab-applied", { body: await page.screenshot(), contentType: "image/png" });
  // Nothing was saved: the catalog has no Pricing agent.
  const catalog = await api(helena, "GET", "/agents");
  expect(JSON.stringify(await catalog.json())).not.toContain('"name":"Pricing"');
});

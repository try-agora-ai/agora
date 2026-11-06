import { expect, type Page, test } from "@playwright/test";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { stackInfo } from "./support/stack.ts";

// #709 (d2), ADR-0084: "Write with AI" on the real stack: the API asks the real run worker, which calls the model
// (faked at the network edge) and leaves the rewrite in Valkey. Igor, of the demo data, writes in a Room of his own.

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

const model = new FakeModel();
let worker: Service | undefined;

test.beforeAll(async () => {
  worker = await startRunWorker(await model.start());
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

// fails if: the rewrite does not come from the run worker's model, replaces the draft before the person takes it, or
// sends a message
test("Fix shows the model's rewrite, and Replace puts it in the composer without sending it", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: /^Igor Santos/ }).click();
    await page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
    const dialog = page.getByRole("dialog", { name: "New room" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(`Rewrite journey ${crypto.randomUUID().slice(0, 8)}`);
    await dialog.getByRole("button", { name: "Create room" }).click();
    await expect(conversation(page)).toBeVisible();
    model.willAnswer({ kind: "reply", text: "We ship the launch on Friday morning." });

    await composer(page).fill("we ship launch friday morning");
    await page.getByRole("button", { name: "Write with AI", exact: true }).click();
    await page.getByRole("menuitem", { name: "Fix" }).click();

    const suggestion = page.getByRole("region", { name: "Suggestion" });
    await expect(suggestion).toContainText("We ship the launch on Friday morning.");
    await expect(composer(page)).toHaveValue("we ship launch friday morning");
    const shot = testInfo.outputPath("write-with-ai-suggestion.png");
    await page.locator('[data-slot="composer"]').locator("..").screenshot({ path: shot });
    await testInfo.attach("write-with-ai-suggestion", { path: shot, contentType: "image/png" });
    await suggestion.getByRole("button", { name: "Replace" }).click();
    await expect(composer(page)).toHaveValue("We ship the launch on Friday morning.");
    await expect(composer(page)).toBeFocused();
    await expect(conversation(page).getByTestId("message-text")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

import { expect } from "@playwright/test";
import { api, bodyOf, composer, messages, test } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";

// ADR-0169 (#1408): a conversation of the personal chat with an agent of the catalog, open only to its audience.

const model = new FakeModel();
let worker: Service | undefined;

test.beforeAll(async () => {
  worker = await startRunWorker(await model.start());
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

// fails if: a person left out of the agent's audience can open a conversation with it, or the person who manages it
// cannot ask it in the personal chat and read its answer there
test("only the agent's audience talks to it in a personal conversation, and the agent answers there", async ({
  signIn,
}) => {
  const creator = await signIn("Helena Prado");
  const outsider = await signIn("Julia Reis");
  const name = `Oracle ${crypto.randomUUID().slice(0, 8)}`;
  // Founder's rule for agents in tests and seeds: GPT-6 Luna.
  const agent = await bodyOf<{ id: string }>(
    await api(creator, "POST", "/agents", {
      name,
      description: "Answers",
      instructions: "Answer.",
      model: "gpt-6-luna",
    }),
    201,
  );
  const audience = { kind: "chosen", userIds: [], groupIds: [] };
  expect((await api(creator, "PUT", `/agents/${agent.id}/talk-audience`, audience)).status()).toBe(200);

  const offered = await bodyOf<{ agents: Array<{ id: string }> }>(
    await api(outsider, "GET", "/conversations/agents"),
    200,
  );
  expect(offered.agents.map((each) => each.id)).not.toContain(agent.id);
  expect((await api(outsider, "POST", "/conversations", { agentId: agent.id })).status()).toBe(404);

  const { page } = creator;
  await page.goto("/conversations");
  await page.getByRole("searchbox", { name: "Search Work" }).first().fill(`Ask ${name}: When do we ship?`);
  await page.getByRole("region", { name: "Ask an agent" }).getByRole("button").click();
  await expect(composer(page)).toHaveAttribute("placeholder", `Ask ${name}…`);
  model.willAnswer({ kind: "reply", text: "We ship on Friday." });
  await composer(page).press("Enter");
  await expect(messages(page).filter({ hasText: "We ship on Friday." })).toHaveCount(1, { timeout: 30_000 });
});

import { assistAgent, createTemporalAgentAssistant } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { defaultPayloadConverter, type Payload } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #761, ADR-0083: Metis in the agent's editor on the real workflow and activity: the model, called on the Run Worker,
// answers once, within its ceiling of tokens, and Temporal's history carries ids only.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** A payload of the history: its data is the encoded value, so a plain search of the history does not find the text. */
const isPayload = (node: object): node is Payload => "data" in node && "metadata" in node;

/** Every payload of a Temporal history, decoded, as `draft-rewrite.wf.test.ts` reads it (ADR-0084). */
function decodedPayloads(history: unknown): unknown[] {
  if (Array.isArray(history)) return history.flatMap(decodedPayloads);
  if (history === null || typeof history !== "object") return [];
  if (isPayload(history)) return [defaultPayloadConverter.fromPayload(history)];
  return Object.values(history).flatMap(decodedPayloads);
}

const asking = {
  draft: {
    name: "",
    description: "",
    instructions: "zqdraft answer pricing questions",
    model: "",
    toolIds: [],
    skillIds: [],
    collectionIds: [],
  },
  messages: [{ from: "person" as const, text: "zqask a pricing agent" }],
};

let env: TestWorkflowEnvironment;
let assistant: ReturnType<typeof createTemporalAgentAssistant>;
beforeAll(async () => {
  env = await startTemporal();
  assistant = createTemporalAgentAssistant({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await assistant?.close();
  await env?.teardown();
});

/** Every history of Metis's workflow so far. */
async function histories() {
  const found = [];
  for await (const workflow of env.client.workflow.list({ query: "WorkflowType = 'agentAssistWorkflow'" })) {
    found.push(await env.client.workflow.getHandle(workflow.workflowId).fetchHistory());
  }
  return found;
}

// fails if: the workflow does not reach the activity, the model is not the Run Worker's, it has no ceiling of tokens,
// the answer does not come back, or the draft, the question or the answer lands in the workflow's history
it("Metis answers with the Run Worker's model, within its ceiling of tokens, and the history carries ids only", async () => {
  const deps = makeTestDeps();
  const { owner: auth } = await roomWithAgent(deps, ada, "hello");
  const model = new FakeAgentRuntime().willReply(
    JSON.stringify({ text: "zqanswer Here is a start.", suggestions: [{ field: "name", value: "Pricing" }] }),
  );
  const worker = await runWorkerFor(env, model, { deps });

  const answered = await worker.runUntil(assistAgent({ ...deps, agentAssistant: assistant }, auth, asking));

  expect(answered).toEqual({
    ok: true,
    value: { text: "zqanswer Here is a start.", suggestions: [{ field: "name", value: "Pricing" }] },
  });
  expect(model.calls.map((call) => [call.messages.at(-1), call.maxOutputTokens])).toEqual([
    ["[Person]: zqask a pricing agent", 8_000],
  ]);
  const [history] = await histories();
  const started = history?.events?.find((event) => event.workflowExecutionStartedEventAttributes);
  expect(decodedPayloads(started?.workflowExecutionStartedEventAttributes?.input)).toEqual([
    { workspaceId: auth.workspaceId, userId: auth.userId, requestId: expect.any(String) },
  ]);
  const kept = JSON.stringify(decodedPayloads(history));
  expect(kept).not.toContain("zqdraft");
  expect(kept).not.toContain("zqask");
  expect(kept).not.toContain("zqanswer");
});

// fails if: a model that fails is called again while the person waits, or the failure is not told as unavailable for
// the person to try again
it("a model that fails is called once, and Metis is unavailable, for the person to try again", async () => {
  const deps = makeTestDeps();
  const { owner: auth } = await roomWithAgent(deps, ada, "hello");
  // Retryable, as a 503 of the provider: still one attempt.
  const model = new FakeAgentRuntime().willFail(503, true);
  const worker = await runWorkerFor(env, model, { deps });

  const answered = await worker.runUntil(assistAgent({ ...deps, agentAssistant: assistant }, auth, asking));

  expect(answered).toEqual({ ok: false, error: { code: "agent_assist_unavailable" } });
  expect(model.calls).toHaveLength(1);
});

import { createTemporalDraftRewriter, rewriteDraft } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { defaultPayloadConverter, type Payload } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #709 (d), ADR-0084: the API's ask for a draft's rewrite on the real workflow and activity: the model, called on the
// Run Worker, rewrites the draft, and Temporal's history carries ids only.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** A payload of the history: its data is the encoded value, so a plain search of the history does not find the text. */
const isPayload = (node: object): node is Payload => "data" in node && "metadata" in node;

/** Every payload of a Temporal history, decoded: what it keeps of each input and result. */
function decodedPayloads(history: unknown): unknown[] {
  if (Array.isArray(history)) return history.flatMap(decodedPayloads);
  if (history === null || typeof history !== "object") return [];
  if (isPayload(history)) return [defaultPayloadConverter.fromPayload(history)];
  return Object.values(history).flatMap(decodedPayloads);
}

let env: TestWorkflowEnvironment;
let rewriter: ReturnType<typeof createTemporalDraftRewriter>;
beforeAll(async () => {
  env = await startTemporal();
  rewriter = createTemporalDraftRewriter({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await rewriter?.close();
  await env?.teardown();
});

// fails if: the workflow does not reach the activity, the model is not the Run Worker's, the rewrite does not come back,
// or the draft or its rewrite lands in the workflow's history
it("a draft is rewritten by the Run Worker's model, and the history carries ids only", async () => {
  const deps = makeTestDeps();
  const { owner: auth, roomId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const model = new FakeAgentRuntime().willReply("zqrewrite We ship on Friday.");
  const worker = await runWorkerFor(env, model, { deps });

  const rewritten = await worker.runUntil(
    rewriteDraft({ ...deps, draftRewriter: rewriter }, auth, {
      roomId,
      text: "zqdraft we ship friday",
      style: "fix",
    }),
  );

  expect(rewritten).toEqual({ ok: true, value: { text: "zqrewrite We ship on Friday." } });
  expect(model.calls.map((call) => call.messages)).toEqual([["zqdraft we ship friday"]]);
  const histories = [];
  for await (const workflow of env.client.workflow.list({ query: "WorkflowType = 'draftRewriteWorkflow'" })) {
    histories.push(await env.client.workflow.getHandle(workflow.workflowId).fetchHistory());
  }
  expect(histories).toHaveLength(1);
  const started = histories[0]?.events?.find((event) => event.workflowExecutionStartedEventAttributes);
  expect(decodedPayloads(started?.workflowExecutionStartedEventAttributes?.input)).toEqual([
    { workspaceId: auth.workspaceId, roomId, userId: auth.userId, requestId: expect.any(String) },
  ]);
  const kept = JSON.stringify(decodedPayloads(histories[0]));
  expect(kept).not.toContain("zqdraft");
  expect(kept).not.toContain("zqrewrite");
});

// fails if: the check of the history above reads the encoded payloads, where no text of a draft can be found
it("the check of the history finds a draft that went in a workflow's input", () => {
  const history = {
    events: [
      {
        workflowExecutionStartedEventAttributes: {
          input: { payloads: [defaultPayloadConverter.toPayload({ text: "zqdraft hi" })] },
        },
      },
    ],
  };

  expect(JSON.stringify(decodedPayloads(history))).toContain("zqdraft");
  // What a plain search of the history would have read instead.
  expect(JSON.stringify(history)).not.toContain("zqdraft");
});

// fails if: a Temporal that is not there makes the ask hang or reject, instead of saying no rewrite came
it("without Temporal to answer, the ask ends with no rewrite", async () => {
  const quick = createTemporalDraftRewriter({ address: "127.0.0.1:1", namespace: "default" });
  try {
    await expect(quick.rewrite({ workspaceId: "w", roomId: "r", userId: "u", requestId: "q" })).resolves.toBe(false);
  } finally {
    await quick.close().catch(() => undefined);
  }
});

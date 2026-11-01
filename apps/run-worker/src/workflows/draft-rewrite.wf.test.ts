import { createTemporalDraftRewriter, rewriteDraft } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #709 (d), ADR-0084: the API's ask for a draft's rewrite on the real workflow and activity: the model, called on the
// Run Worker, rewrites the draft, and Temporal's history carries ids only.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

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
  const workflows = [];
  for await (const workflow of env.client.workflow.list({ query: "WorkflowType = 'draftRewriteWorkflow'" })) {
    workflows.push(JSON.stringify(await env.client.workflow.getHandle(workflow.workflowId).fetchHistory()));
  }
  expect(workflows).toHaveLength(1);
  expect(workflows[0]).not.toContain("zqdraft");
  expect(workflows[0]).not.toContain("zqrewrite");
});

// fails if: a Run Worker that is not there makes the ask hang or fail, instead of leaving no rewrite in time
it("without a Run Worker to answer, the ask ends with no rewrite", async () => {
  const deps = makeTestDeps();
  const quick = createTemporalDraftRewriter({ address: "127.0.0.1:1", namespace: "default" });
  try {
    await expect(quick.rewrite({ workspaceId: "w", requestId: "r" })).resolves.toBe(false);
  } finally {
    await quick.close().catch(() => undefined);
  }
  expect(await deps.redis.take("draft-rewrite:w:r:result")).toBeNull();
});

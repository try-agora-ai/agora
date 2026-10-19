import { agentQueueWorkflowId, type RunRequest, runWorkflowId } from "@agora/contracts";
import { type AuthContext, createTemporalRunLauncher, listRoomEvents, queueRuns } from "@agora/domain";
import { collectionInRoom, FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #250: the agent searches the Room's Collections on its own and its reply cites what it found, against Temporal's
// development server, with a faked model and a faked Core.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

/** Ada's Room with Atlas, a run queued for her request, and what the run's request carries. */
async function queuedRun(deps: TestDeps): Promise<{ request: RunRequest; owner: AuthContext; requestSeq: number }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  return { request, owner, requestSeq };
}

/** The payloads of the agents' messages in the Room, in the log's order. */
async function agentPayloads(deps: TestDeps, owner: AuthContext, roomId: string): Promise<unknown[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload] : [],
  );
}

/** The refs the search gave the model, in its order. */
const refsIn = (output: string) => [...output.matchAll(/ref="([^"]+)"/g)].map((match) => match[1]);

// fails if: the run offers no search, the search does not reach the Room's Collection, or the reply posted does not
// carry the citation of the chunk the agent marked, numbered, with its source, title, origin and the chunk itself
it("the posted reply carries the citation of the chunk found", async () => {
  const deps = makeTestDeps();
  const { request, owner, requestSeq } = await queuedRun(deps);
  const { dataSourceId } = await collectionInRoom(deps, owner, request.roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [
      {
        documentId: "page-launch-plan",
        title: "Launch plan",
        text: "We ship on Friday, after the review.",
        sourceUrl: "https://www.notion.so/acme/launch-plan",
      },
    ],
  });
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "when do we ship" },
    (output) => `We ship on Friday :cite[${refsIn(output)[0]}].`,
  );
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(await agentPayloads(deps, owner, request.roomId)).toEqual([
    {
      text: "We ship on Friday :cite[1].",
      replyToSeq: requestSeq,
      citations: [
        {
          number: 1,
          sourceKind: "notion",
          title: "Launch plan",
          sourceUrl: "https://www.notion.so/acme/launch-plan",
          fileId: null,
          snippet: "We ship on Friday, after the review.",
          documentId: "page-launch-plan",
          dataSourceId,
        },
      ],
    },
  ]);
});

import { type RunRequest, roomScheduleWorkflowId, runWorkflowId } from "@agora/contracts";
import { type AuthContext, createTemporalRunLauncher, listRoomEvents, queueRuns } from "@agora/domain";
import {
  FakeAgentRuntime,
  type FakeLinearMcpServer,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  roomWithAgent,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #384: the agent calls a "Read" operation of a Tool on its own, and its reply posts what it read, against Temporal's
// development server, with a faked model and the fake Linear on the network.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const TOKEN = "lin_api_dedicated-account";

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
let linear: FakeLinearMcpServer | undefined;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

/** Ada's Room with Atlas given the Linear Tool, `list_issues` and `get_issue` "Read", and a run for her request. */
async function queuedRun(
  deps: TestDeps,
  server: FakeLinearMcpServer,
): Promise<{ request: RunRequest; owner: AuthContext }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const toolId = await linearTool(deps, owner, server, { token: TOKEN, read: ["list_issues", "get_issue"] });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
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
  return { request, owner };
}

// fails if: the run offers no operation of the agent's Tool, the read does not reach the server once, or the reply
// written on what it read is not the one posted
it("the agent reads Linear through its Tool, and the reply on what it read is posted", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { request, owner } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__list_issues", { team: "ENG" }, (output) =>
    output.includes('"ENG-1"') ? "ENG-1 is open: Checkout fails on Safari." : "I could not read Linear.",
  );
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    // ADR-0066: the Room's schedule starts the run, and ends once its runs ended and nothing waits.
    await env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId)).result();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([{ operation: "list_issues", args: { team: "ENG" } }]);
  const log = await listRoomEvents(deps, owner, { roomId: request.roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const replies = log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
  expect(replies).toEqual(["ENG-1 is open: Checkout fails on Safari."]);
});

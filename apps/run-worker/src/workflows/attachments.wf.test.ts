import { randomUUID } from "node:crypto";
import { runWorkflowId } from "@agora/contracts";
import { createTemporalRunLauncher, postMessage, queueRuns, uploadAttachment } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, mentionOf, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { decodedPayloads, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #709 (c2b): a run whose request went with an image, on the real workflow and activities: the image reaches a model
// that sees images, and neither it nor the request's files are kept in Temporal's history.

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

// fails if: the run's activity does not ask the runtime whether its model sees images, so the image never reaches it,
// or the image or a file's text lands in the workflow's history
it("a request's image reaches a model that sees images, and nothing of the files stays in the history", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const board = await uploadAttachment(deps, owner, { roomId, name: "Board.png", content: new Uint8Array([1, 2]) });
  const plan = await uploadAttachment(deps, owner, { roomId, name: "Plan.md", content: new Uint8Array([1]) });
  if (!board.ok || !plan.ok) throw new Error("the files were not sent");
  deps.messageAttachments.willRead(board.value.id, { kind: "image", mediaType: "image/png", data: "zqimageAQI=" });
  deps.messageAttachments.willRead(plan.value.id, { kind: "text", text: "zqplantext", cut: false });
  const words = "@Atlas look";
  const message = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: words,
    ...mentionOf(words, agentId),
    attachments: [board.value.id, plan.value.id],
  });
  if (!message.ok) throw new Error(message.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: message.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const runtime = new FakeAgentRuntime().willSeeImages().willReply("A board and a plan.");
  const worker = await runWorkerFor(env, runtime, { deps });
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };

  const history = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    await handle.result();
    // Decoded: the payloads of the history are encoded, and a search of it as it comes finds no text of them.
    return JSON.stringify(decodedPayloads(await handle.fetchHistory()));
  });

  expect(runtime.calls.map((call) => call.images?.map((image) => image.name))).toEqual([["Board.png"]]);
  expect(history).not.toContain("zqimage");
  expect(history).not.toContain("zqplantext");
});

import { randomUUID } from "node:crypto";
import {
  type AgentRuntime,
  createConversation,
  deleteConversation,
  listRoomEvents,
  postMessageAndRequestRuns,
  queueRuns,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace, roomWithAgent } from "@agora/domain/testing";
import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, it } from "vitest";
import { defaultSettings } from "../testing/temporal.ts";
import { createActivities } from "./index.ts";

// The SDK's extra function generic prevents return-type inference in TypeScript 7.
function runActivity<Args extends unknown[], Result>(
  environment: MockActivityEnvironment,
  action: (...args: Args) => Promise<Result>,
  ...args: Args
): Promise<Result> {
  return environment.run<Args, Result, typeof action>(action, ...args);
}

// fails if: a personal generation carries text across activities, a normal Room loses it, or token timing is dropped
it.each([false, true])(
  "only personal replies cross activities by reference, with token timing available: %s",
  async (timed) => {
    const deps = makeTestDeps();
    const shared = await roomWithAgent(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
    const [run] = await queueRuns(deps, shared.owner, {
      roomId: shared.roomId,
      triggerSeq: shared.requestSeq,
      agentIds: [shared.agentId],
    });
    if (!run) throw new Error("no Room run");
    const { auth } = await ownerOfNewWorkspace(deps, { subject: "bea", email: "bea@test.dev", name: "Bea" });
    const conversation = await createConversation(deps, auth, {});
    if (!conversation.ok) throw new Error(conversation.error.code);
    await postMessageAndRequestRuns(deps, auth, {
      roomId: conversation.value.id,
      eventId: randomUUID(),
      text: "Private question",
    });
    const personal = deps.runLauncher.launched[0];
    if (!personal) throw new Error("no personal run");
    const fake = new FakeAgentRuntime().willReply("A shared reply").willReply("A private reply");
    const agentRuntime: AgentRuntime = {
      readsImages: () => fake.readsImages(),
      contextWindow: () => undefined,
      async reply(input) {
        if (timed) {
          input.onModelTiming?.("request");
          input.onModelTiming?.("token");
        }
        return fake.reply(input);
      },
    };
    const activities = createActivities({ ...deps, agentRuntime }, defaultSettings());
    const activity = new MockActivityEnvironment();
    const sharedRequest = {
      runId: run.runId,
      roomId: shared.roomId,
      agentId: shared.agentId,
      workspaceId: shared.owner.workspaceId,
      requestedBy: shared.owner.userId,
      role: shared.owner.role,
    };
    for (const [request, actor, expectedText, privateReply] of [
      [sharedRequest, shared.owner, "A shared reply", false],
      [personal, auth, "A private reply", true],
    ] as const) {
      await runActivity(activity, activities.markRunWorking, request);
      const { permissionsVersion } = await runActivity(activity, activities.beginGeneration, request);
      const before = performance.timeOrigin + performance.now();
      const generated = await runActivity(activity, activities.generateReplyV3, request, {
        keepPartial: true,
        firstTaskAt: before,
      });
      expect(generated.kind).toBe("reply");
      if (generated.kind !== "reply") throw new Error("no reply");
      expect(generated.text).toBe(privateReply ? "" : expectedText);
      if (privateReply) expect(generated.replyId).toEqual(expect.any(String));
      else expect(generated).not.toHaveProperty("replyId");
      if (timed) {
        expect(generated.lastTokenAt).toBeGreaterThanOrEqual(before);
        expect(generated.lastTokenAt).toBeLessThanOrEqual(performance.timeOrigin + performance.now());
      } else expect(generated).not.toHaveProperty("lastTokenAt");
      expect(
        await runActivity(
          activity,
          activities.postGatedReplyV3,
          request,
          { ...generated, sources: generated.sources ?? [], permissionsVersion },
          0,
        ),
      ).toEqual({ outcome: "posted" });
      const log = await listRoomEvents(deps, actor, { roomId: request.roomId, limit: 50 });
      expect(
        log.ok &&
          log.value.events.flatMap((event) =>
            event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
          ),
      ).toEqual([expectedText]);
    }
  },
);

// fails if: cancellation from an older Room workflow reads a personal buffer or changes its optional version semantics
it.each([false, true])(
  "a Room cancellation posts its partial reply with a generation version: %s",
  async (versioned) => {
    const deps = makeTestDeps();
    const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
      subject: "ada",
      email: "ada@test.dev",
      name: "Ada",
    });
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    if (!run) throw new Error("no Room run");
    const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "bea", email: "bea@test.dev", name: "Bea" });
    const activities = createActivities({ ...deps, agentRuntime: new FakeAgentRuntime() }, defaultSettings());
    const activity = new MockActivityEnvironment();
    const request = {
      runId: run.runId,
      roomId,
      agentId,
      workspaceId: owner.workspaceId,
      requestedBy: owner.userId,
      role: owner.role,
    };
    await runActivity(activity, activities.markRunWorking, request);
    const begun = versioned ? await runActivity(activity, activities.beginGeneration, request) : undefined;
    await expect(
      runActivity(
        activity,
        activities.endCancelledRun,
        { ...request, workspaceId: other.workspaceId, requestedBy: other.userId, role: other.role },
        "Not my partial reply",
        begun?.permissionsVersion,
      ),
    ).rejects.toMatchObject({ type: "run_not_found" });
    expect(
      await runActivity(
        activity,
        activities.endCancelledRun,
        request,
        "A shared partial reply",
        begun?.permissionsVersion,
      ),
    ).toEqual({ outcome: "partial_posted" });
    const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
    expect(
      log.ok &&
        log.value.events.flatMap((event) =>
          event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
        ),
    ).toEqual(["A shared partial reply\n\nAtlas was stopped before finishing."]);
  },
);

// fails if: a generation that lost access tries to buffer an absent reply or calls the model after deletion
it("a personal generation after deletion ends without calling the model or transporting reply content", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Private question" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("no personal run");
  const runtime = new FakeAgentRuntime();
  const activities = createActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
  const activity = new MockActivityEnvironment();
  await runActivity(activity, activities.markRunWorking, request);
  await runActivity(activity, activities.beginGeneration, request);
  expect((await deleteConversation(deps, auth, { conversationId: roomId })).ok).toBe(true);
  expect(
    await runActivity(activity, activities.generateReplyV3, request, {
      keepPartial: true,
      firstTaskAt: performance.timeOrigin + performance.now(),
    }),
  ).toEqual({ kind: "ended", outcome: "requester_lost_access" });
  expect(runtime.calls).toEqual([]);
});

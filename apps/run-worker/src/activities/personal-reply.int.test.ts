import { randomUUID } from "node:crypto";
import {
  type AgentRuntime,
  createConversation,
  listRoomEvents,
  postMessageAndRequestRuns,
  queueRuns,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace, roomWithAgent } from "@agora/domain/testing";
import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, it } from "vitest";
import { defaultSettings } from "../testing/temporal.ts";
import { createActivities } from "./index.ts";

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
      await activity.run(activities.markRunWorking, request);
      const { permissionsVersion } = await activity.run(activities.beginGeneration, request);
      const before = performance.timeOrigin + performance.now();
      const generated = await activity.run(activities.generateReplyV3, request, {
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
        await activity.run(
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

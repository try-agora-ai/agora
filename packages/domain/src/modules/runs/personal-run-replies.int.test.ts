import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createRedisClient } from "../../platform/redis.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { createConversation, deleteConversation, listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { readPersonalRunReply, storePersonalRunReply } from "./personal-run-replies.ts";
import { postRunReply } from "./post-run-reply.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

async function buffers(deps: ReturnType<typeof makeTestDeps>) {
  const client = createRedisClient(testWorker().redisUrl);
  await client.connect();
  try {
    const keys: string[] = [];
    for await (const page of client.scanIterator({ MATCH: `${deps.redis.keyPrefix}personal-run-reply:*`, COUNT: 100 }))
      keys.push(...page);
    return keys;
  } finally {
    await client.close();
  }
}
async function queued(deps: ReturnType<typeof makeTestDeps>, subject: string) {
  const { auth } = await ownerOfNewWorkspace(deps, { subject, email: `${subject}@test.dev`, name: subject });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "private question" });
  const request = deps.runLauncher.launched.at(-1);
  if (!request) throw new Error("No run");
  await changeRunState(deps, auth, { runId: request.runId, status: "working" });
  return { auth, roomId, runId: request.runId };
}

// fails if: a successful private post retains its buffer, or cleaning it breaks idempotent posting
it("posting a personal reply clears the run's buffers and a retry reads the persisted outcome", async () => {
  const deps = makeTestDeps();
  const first = await queued(deps, "ada");
  const other = await queued(deps, "cy");
  const replyId = await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "private answer" });
  const otherId = await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other answer" });
  if (!replyId || !otherId) throw new Error("No buffer");
  expect(await buffers(deps)).toHaveLength(2);
  const input = { runId: first.runId, text: "private answer" };
  expect((await postRunReply(deps, first.auth, input)).ok).toBe(true);
  expect(await buffers(deps)).toHaveLength(1);
  const retried = { ...input, text: await readPersonalRunReply(deps, first.auth, { runId: first.runId, replyId }) };
  expect(await postRunReply(deps, first.auth, retried)).toMatchObject({
    ok: true,
    value: { outcome: "posted", resent: true },
  });
  expect(await readPersonalRunReply(deps, other.auth, { runId: other.runId, replyId: otherId })).toBe("other answer");
  await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "late attempt after the post" });
  expect(await buffers(deps)).toHaveLength(1);
  const events = await listRoomEvents(deps, first.auth, { roomId: first.roomId, limit: 50 });
  expect(
    events.ok &&
      events.value.events.flatMap((event) =>
        event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
      ),
  ).toEqual(["private answer"]);
});

// fails if: deletion leaves any buffer or a generation finishing afterwards recreates private content
it("deleting a conversation clears its buffers and late generation does not recreate them", async () => {
  const deps = makeTestDeps();
  const first = await queued(deps, "ada");
  const other = await queued(deps, "cy");
  await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "private pending" });
  await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other pending" });
  expect(await buffers(deps)).toHaveLength(2);
  expect((await deleteConversation(deps, first.auth, { conversationId: first.roomId })).ok).toBe(true);
  expect(await buffers(deps)).toHaveLength(1);
  const replyId = await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "late private answer" });
  expect(replyId).toEqual(expect.any(String));
  expect(await buffers(deps)).toHaveLength(1);
});

// fails if: cancellation without partial text leaves a buffer from an earlier model attempt
it("ending a cancelled personal run without partial text clears its buffers and preserves another workspace", async () => {
  const deps = makeTestDeps();
  const first = await queued(deps, "ada");
  const other = await queued(deps, "cy");
  await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "earlier private attempt" });
  await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other pending" });
  expect(await buffers(deps)).toHaveLength(2);
  expect(await endCancelledRun(deps, first.auth, { runId: first.runId, text: "" })).toMatchObject({
    ok: true,
    value: { outcome: "nothing_posted" },
  });
  expect(await buffers(deps)).toHaveLength(1);
});

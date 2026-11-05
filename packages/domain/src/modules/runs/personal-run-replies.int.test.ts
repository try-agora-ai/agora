import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createRedisClient } from "../../platform/redis.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { createConversation, deleteConversation, listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { endStoppedRun } from "./end-stopped-run.ts";
import { readPersonalRunReply, storePersonalRunReply } from "./personal-run-replies.ts";
import { postRunReply } from "./post-run-reply.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { stopRun } from "./stop-run.ts";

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
async function queued(deps: ReturnType<typeof makeTestDeps>, subject: string, working = true) {
  const { auth } = await ownerOfNewWorkspace(deps, { subject, email: `${subject}@test.dev`, name: subject });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "private question" });
  const request = deps.runLauncher.launched.at(-1);
  if (!request) throw new Error("No run");
  if (working) await changeRunState(deps, auth, { runId: request.runId, status: "working" });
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
  expect(retried.text).toBe("");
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
it.each(["", "  \n\t"])(
  "a cancelled personal run with blank partial text %j clears its buffers and preserves another workspace",
  async (text) => {
    const deps = makeTestDeps();
    const first = await queued(deps, "ada");
    const other = await queued(deps, "cy");
    await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "earlier private attempt" });
    await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other pending" });
    expect(await buffers(deps)).toHaveLength(2);
    expect(await endCancelledRun(deps, first.auth, { runId: first.runId, text })).toMatchObject({
      ok: true,
      value: { outcome: "nothing_posted" },
    });
    expect(await buffers(deps)).toHaveLength(1);
  },
);

// fails if: private buffers expire earlier/later than the documented recovery window or are read from another workspace
it("personal reply buffers expire in seven days and cannot be read or stored through another workspace", async () => {
  const deps = makeTestDeps();
  const first = await queued(deps, "ada");
  const other = await queued(deps, "cy");
  const replyId = await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "private answer" });
  if (!replyId) throw new Error("No buffer");
  const client = createRedisClient(testWorker().redisUrl);
  await client.connect();
  try {
    const [key] = await buffers(deps);
    if (!key) throw new Error("No buffer key");
    const ttl = await client.ttl(key);
    expect(ttl).toBeGreaterThanOrEqual(604740);
    expect(ttl).toBeLessThanOrEqual(604800);
  } finally {
    await client.close();
  }
  await expect(readPersonalRunReply(deps, other.auth, { runId: first.runId, replyId })).rejects.toThrow(
    "The run was not found",
  );
  await expect(storePersonalRunReply(deps, other.auth, { runId: first.runId, text: "Intrusion" })).rejects.toThrow(
    "The run was not found",
  );
  expect(await endCancelledRun(deps, other.auth, { runId: first.runId, text: "" })).toEqual({
    ok: false,
    error: { code: "run_not_found" },
  });
  expect(await readPersonalRunReply(deps, first.auth, { runId: first.runId, replyId })).toBe("private answer");
});

// fails if: a missing buffer in a live run is treated as a successful empty answer, or deletion leaves readable content
it.each([false, true])("a missing buffer in a live personal run fails closed, working: %s", async (working) => {
  const deps = makeTestDeps();
  const first = await queued(deps, "ada", working);
  const other = await queued(deps, "cy");
  await expect(readPersonalRunReply(deps, first.auth, { runId: first.runId, replyId: randomUUID() })).rejects.toThrow(
    "The personal run's reply buffer is unavailable",
  );
  const replyId = await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other pending" });
  if (!replyId) throw new Error("No buffer");
  expect(await readPersonalRunReply(deps, other.auth, { runId: other.runId, replyId })).toBe("other pending");
  expect((await deleteConversation(deps, first.auth, { conversationId: first.roomId })).ok).toBe(true);
  expect(await readPersonalRunReply(deps, first.auth, { runId: first.runId, replyId: randomUUID() })).toBe("");
});

// fails if: finishing one run clears another run of the same conversation or leaves an orphan from an earlier attempt
it("posting clears all attempts of just that run and preserves another run of the conversation and another workspace", async () => {
  const deps = makeTestDeps();
  const stopped = await queued(deps, "ada");
  const other = await queued(deps, "cy");
  const stoppedId = await storePersonalRunReply(deps, stopped.auth, { runId: stopped.runId, text: "stopped partial" });
  // ADR-0097: only a run someone stopped, its workflow not ended yet, sits beside the next run of a conversation.
  await stopRun(deps, stopped.auth, { roomId: stopped.roomId, runId: stopped.runId, eventId: randomUUID() });
  await postMessageAndRequestRuns(deps, stopped.auth, {
    roomId: stopped.roomId,
    eventId: randomUUID(),
    text: "Next question",
  });
  const next = deps.runLauncher.launched.at(-1);
  if (!next) throw new Error("No next run");
  await changeRunState(deps, stopped.auth, { runId: next.runId, status: "working" });
  await storePersonalRunReply(deps, stopped.auth, { runId: next.runId, text: "old attempt" });
  await storePersonalRunReply(deps, stopped.auth, { runId: next.runId, text: "current answer" });
  const otherId = await storePersonalRunReply(deps, other.auth, { runId: other.runId, text: "other answer" });
  if (!stoppedId || !otherId) throw new Error("No buffers");
  expect(await buffers(deps)).toHaveLength(4);
  expect((await postRunReply(deps, stopped.auth, { runId: next.runId, text: "current answer" })).ok).toBe(true);
  expect(await buffers(deps)).toHaveLength(2);
  expect(await readPersonalRunReply(deps, stopped.auth, { runId: stopped.runId, replyId: stoppedId })).toBe(
    "stopped partial",
  );
  expect(await readPersonalRunReply(deps, other.auth, { runId: other.runId, replyId: otherId })).toBe("other answer");
});

// fails if: either Stop completion retains private partials, clears another run, or a late generation recreates them
it.each(["signal", "post gate"] as const)(
  "Stop through %s clears only that run's buffers, including repeated completion and late generation",
  async (route) => {
    const deps = makeTestDeps();
    const first = await queued(deps, "ada");
    const other = await queued(deps, "cy");
    const replyId = await storePersonalRunReply(deps, first.auth, {
      runId: first.runId,
      text: "zqstop-buffered-partial",
    });
    await storePersonalRunReply(deps, first.auth, { runId: first.runId, text: "zqstop-earlier-attempt" });
    const otherId = await storePersonalRunReply(deps, other.auth, {
      runId: other.runId,
      text: "zqstop-other-workspace",
    });
    if (!replyId || !otherId) throw new Error("No buffers");
    const input = { runId: first.runId, replyId };
    expect(await buffers(deps)).toHaveLength(3);
    expect(
      await stopRun(deps, other.auth, { roomId: first.roomId, runId: first.runId, eventId: randomUUID() }),
    ).toEqual({ ok: false, error: { code: "room_not_found" } });
    expect(await endStoppedRun(deps, other.auth, { runId: first.runId })).toEqual({
      ok: false,
      error: { code: "run_not_found" },
    });
    expect(await readPersonalRunReply(deps, first.auth, input)).toBe("zqstop-buffered-partial");
    expect(
      await stopRun(deps, first.auth, { roomId: first.roomId, runId: first.runId, eventId: randomUUID() }),
    ).toMatchObject({ ok: true, value: { outcome: "stopped", stoppedFrom: "working" } });
    // ADR-0097: the next run does not wait for a stopped run's workflow to end it.
    await postMessageAndRequestRuns(deps, first.auth, {
      roomId: first.roomId,
      eventId: randomUUID(),
      text: "Next question",
    });
    const next = deps.runLauncher.launched.at(-1);
    if (!next) throw new Error("No next run");
    expect((await changeRunState(deps, first.auth, { runId: next.runId, status: "working" })).ok).toBe(true);
    const nextId = await storePersonalRunReply(deps, first.auth, { runId: next.runId, text: "zqstop-next-run" });
    if (!nextId) throw new Error("No next buffer");
    expect(await buffers(deps)).toHaveLength(4);
    const complete = async () =>
      route === "signal"
        ? endStoppedRun(deps, first.auth, { runId: first.runId })
        : postRunReply(deps, first.auth, {
            runId: first.runId,
            text: await readPersonalRunReply(deps, first.auth, input),
          });
    expect(await complete()).toMatchObject({ ok: true, value: { outcome: "stopped", resent: false } });
    const log = await listRoomEvents(deps, first.auth, { roomId: first.roomId, limit: 50 });
    expect(
      log.ok && log.value.events.filter((event) => event.type === "message.posted" && event.author.type === "agent"),
    ).toEqual([]);
    expect(
      log.ok &&
        log.value.events
          .filter((event) => event.type === "run.state_changed" && event.payload.runId === first.runId)
          .at(-1),
    ).toMatchObject({ payload: { status: "cancelled", reason: "stopped" } });
    expect(await readPersonalRunReply(deps, other.auth, { runId: other.runId, replyId: otherId })).toBe(
      "zqstop-other-workspace",
    );
    expect(await readPersonalRunReply(deps, first.auth, { runId: next.runId, replyId: nextId })).toBe(
      "zqstop-next-run",
    );
    expect(await readPersonalRunReply(deps, first.auth, input)).toBe("");
    expect(await buffers(deps)).toHaveLength(2);
    expect(await complete()).toMatchObject({ ok: true, value: { outcome: "stopped", resent: true } });
    const lateId = await storePersonalRunReply(deps, first.auth, {
      runId: first.runId,
      text: "zqstop-late-generation",
    });
    if (!lateId) throw new Error("No late reference");
    expect(await readPersonalRunReply(deps, first.auth, { runId: first.runId, replyId: lateId })).toBe("");
    expect(await buffers(deps)).toHaveLength(2);
    expect(await readPersonalRunReply(deps, first.auth, { runId: next.runId, replyId: nextId })).toBe(
      "zqstop-next-run",
    );
    expect(await readPersonalRunReply(deps, other.auth, { runId: other.runId, replyId: otherId })).toBe(
      "zqstop-other-workspace",
    );
    expect(JSON.stringify(deps.logger.lines)).not.toContain("zqstop-");
  },
);

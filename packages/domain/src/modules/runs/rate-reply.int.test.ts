import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { appendEvent, findEventBySeq } from "../rooms/index.ts";
import { listOwnRatings, rateReply, readAgentReplyRatings } from "./rate-reply.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const NOTE = "The launch moved to March, not January";

/** A Room with Atlas, a member Bea, and a reply of Atlas to the Owner's request. */
async function scenario() {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const reply = await appendEvent(
    deps,
    owner,
    {
      roomId,
      eventId: randomUUID(),
      type: "message.posted",
      author: { type: "agent", id: agentId },
      payload: { text: "We launch in January." },
    },
    { authorize: async () => ok(undefined) },
  );
  if (!reply.ok) throw new Error(reply.error.code);
  return { deps, owner, member, roomId, agentId, replySeq: reply.value.event.seq };
}

const own = async (deps: ReturnType<typeof makeTestDeps>, auth: AuthContext, roomId: string) => {
  const read = await listOwnRatings(deps, auth, { roomId });
  if (!read.ok) throw new Error(read.error.code);
  return read.value;
};

// fails if: a rating is not kept per person, cannot be changed, or one person sees another's rating
it("each member rates a reply privately, and a second rating changes the first", async () => {
  const { deps, owner, member, roomId, replySeq } = await scenario();

  expect((await rateReply(deps, member, { roomId, messageSeq: replySeq, rating: "up" })).ok).toBe(true);
  expect(
    (await rateReply(deps, member, { roomId, messageSeq: replySeq, rating: "down", reason: "wrong_facts", note: NOTE }))
      .ok,
  ).toBe(true);
  expect((await rateReply(deps, owner, { roomId, messageSeq: replySeq, rating: "up" })).ok).toBe(true);

  expect(await own(deps, member, roomId)).toEqual([
    { messageSeq: replySeq, rating: "down", reason: "wrong_facts", note: NOTE, correctionSeq: null },
  ]);
  expect(await own(deps, owner, roomId)).toEqual([
    { messageSeq: replySeq, rating: "up", reason: null, note: null, correctionSeq: null },
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("March");
});

// fails if: withdrawing deletes the row or leaves the correction behind
it("withdrawing a rating keeps the row with no rating and no correction", async () => {
  const { deps, member, roomId, replySeq } = await scenario();
  await rateReply(deps, member, { roomId, messageSeq: replySeq, rating: "down", reason: "tone", note: NOTE });

  expect((await rateReply(deps, member, { roomId, messageSeq: replySeq, rating: null })).ok).toBe(true);

  expect(await own(deps, member, roomId)).toEqual([
    { messageSeq: replySeq, rating: null, reason: null, note: null, correctionSeq: null },
  ]);
});

// fails if: "Redo" does not post the person's message mentioning the agent, or does not ask for a run
it("Redo posts the correction as the member's message to the same agent and queues its run", async () => {
  const { deps, member, roomId, agentId, replySeq } = await scenario();

  const rated = await rateReply(deps, member, {
    roomId,
    messageSeq: replySeq,
    rating: "down",
    reason: "missed_context",
    note: NOTE,
    askAgain: { eventId: randomUUID() },
  });

  if (!rated.ok) throw new Error(rated.error.code);
  const seq = rated.value.correctionSeq;
  if (seq === null) throw new Error("no correction message");
  const posted = await findEventBySeq(deps.db, member, roomId, seq);
  expect(posted?.type === "message.posted" && posted.author).toEqual({ type: "user", id: member.userId });
  expect(posted?.type === "message.posted" && posted.payload.text).toBe(
    `@Atlas Please redo your reply that starts "We launch in January." What was wrong: missed context. ${NOTE}`,
  );
  expect(posted?.type === "message.posted" && posted.payload.mentions).toEqual([{ type: "agent", id: agentId }]);
  expect(deps.runLauncher.launched.map((run) => [run.agentId, run.requestedBy])).toContainEqual([
    agentId,
    member.userId,
  ]);
  expect((await own(deps, member, roomId))[0]?.correctionSeq).toBe(seq);
});

// fails if: an Owner who only reads the Room rates, or a person's message is rated as a reply
it("only an active member rates, and only an agent's reply", async () => {
  const { deps, owner, member, roomId, replySeq } = await scenario();
  const reader = await personIn(deps, owner.workspaceId, { subject: "o2", email: "o2@acme.test", name: "Cy" }, "owner");

  expect(await rateReply(deps, reader.auth, { roomId, messageSeq: replySeq, rating: "up" })).toEqual({
    ok: false,
    error: { code: "not_a_member" },
  });
  expect(await rateReply(deps, member, { roomId, messageSeq: 1, rating: "up" })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
});

// fails if: a person of another workspace rates the reply or reads the agent's counts
it("another workspace neither rates the reply nor reads the agent's counts", async () => {
  const { deps, owner, member, roomId, agentId, replySeq } = await scenario();
  const { owner: outsider } = await roomWithAgent(deps, linus);
  await rateReply(deps, member, { roomId, messageSeq: replySeq, rating: "down", reason: "wrong_facts" });

  expect(await rateReply(deps, outsider, { roomId, messageSeq: replySeq, rating: "up" })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await readAgentReplyRatings(deps, outsider, { agentId })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  expect(await readAgentReplyRatings(deps, owner, { agentId })).toEqual({
    ok: true,
    value: { up: 0, down: 1, reasons: { wrong_facts: 1, missed_context: 0, tone: 0, other: 0 }, corrections: 0 },
  });
});

// fails if: a member reads the counts that only who sees Usage reads
it("a member does not read an agent's counts", async () => {
  const { deps, member, agentId } = await scenario();
  expect(await readAgentReplyRatings(deps, member, { agentId })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
});

import { AgentReplyRatingsResponse, Problem, ReplyRatingsResponse } from "@agora/contracts";
import { changeRunState, listRoomEvents, postRunReply, queueRuns } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const ada = { subject: "ada", email: "ada@acme.test", name: "Ada" };

/** Atlas answered the Owner's request in the default Room; Ada signs in with a session. */
async function answered() {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await postRunReply(deps, owner, { runId: run.runId, text: "We launch in January." });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  const reply = events.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  if (!reply) throw new Error("No reply");
  const session = await signIn(deps, "google", ada);
  const headers = { ...Object.fromEntries(session), "content-type": "application/json" };
  return { deps, app: createApp(deps), owner, roomId, agentId, replySeq: reply.seq, headers };
}

// fails if: the rating is not stored for the person, or the boundary answers with another shape
it("a member rates a reply, reads their own rating back, and the Owner reads the agent's counts", async () => {
  const { app, roomId, agentId, replySeq, headers } = await answered();

  const rated = await app.request(`/rooms/room_${roomId}/replies/${replySeq}/rating`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ rating: "down", reason: "tone", note: "Too curt" }),
  });

  expect(rated.status).toBe(200);
  const own = await expectJson(
    await app.request(`/rooms/room_${roomId}/replies/ratings`, { headers }),
    200,
    ReplyRatingsResponse,
  );
  expect(own.ratings).toEqual([
    { messageSeq: replySeq, rating: "down", reason: "tone", note: "Too curt", correctionSeq: null },
  ]);
  const counts = await expectJson(
    await app.request(`/agents/agent_${agentId}/reply-ratings`, { headers }),
    200,
    AgentReplyRatingsResponse,
  );
  expect(counts).toEqual({
    up: 0,
    down: 1,
    reasons: { wrong_facts: 0, missed_context: 0, tone: 1, other: 0 },
    corrections: 0,
  });
});

// fails if: a correction is accepted with a thumbs up, a session is not required, or another workspace learns the Room
it("the boundary validates the correction, requires a session and hides other workspaces", async () => {
  const { deps, app, owner, roomId, agentId, replySeq, headers } = await answered();
  const path = `/rooms/room_${roomId}/replies/${replySeq}/rating`;
  const outsider = await ownerOfNewWorkspace(deps, { subject: "o", email: "o@globex.test", name: "O" }, "Globex");
  const member = await personIn(deps, owner.workspaceId, { subject: "m", email: "m@acme.test", name: "M" }, "member");

  const invalid = await app.request(path, {
    method: "PUT",
    headers,
    body: JSON.stringify({ rating: "up", reason: "tone" }),
  });
  expect(invalid.status).toBe(400);
  expect((await app.request(path, { method: "PUT", body: JSON.stringify({ rating: "up" }) })).status).toBe(401);
  const foreign = await app.request(path, {
    method: "PUT",
    headers: { ...Object.fromEntries(outsider.headers), "content-type": "application/json" },
    body: JSON.stringify({ rating: "up" }),
  });
  await expectJson(foreign, 404, Problem);
  const memberCounts = await app.request(`/agents/agent_${agentId}/reply-ratings`, {
    headers: Object.fromEntries(member.headers),
  });
  await expectJson(memberCounts, 404, Problem);
});

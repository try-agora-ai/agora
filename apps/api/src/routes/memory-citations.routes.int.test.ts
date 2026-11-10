import { randomUUID } from "node:crypto";
import { Problem, RoomEventsResponse, toPublicId } from "@agora/contracts";
import { changeRunState, markMemory, postRunReply, queueRuns } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: memory citations lose prefixed version/source metadata or their message link bypasses Room authorization
it("serves a cited memory's original message only to readers of the Room", async () => {
  const at = "2026-11-10T12:00:00.000Z";
  const deps = makeTestDeps({ clock: { now: () => new Date(at) } });
  const account = { subject: "ada", email: "ada@acme.test", name: "Ada" };
  const text = "We agreed to launch the beta on Friday";
  const s = await roomWithAgent(deps, account, text);
  const memory = await markMemory(deps, s.owner, {
    roomId: s.roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: text,
    sourceSeq: s.requestSeq,
  });
  if (!memory.ok) throw Error(memory.error.code);
  const [run] = await queueRuns(deps, s.owner, { roomId: s.roomId, triggerSeq: s.requestSeq, agentIds: [s.agentId] });
  if (!run) throw Error("Missing Run");
  await changeRunState(deps, s.owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, s.owner, {
    runId: run.runId,
    text: "Friday :cite[mem]",
    sources: [
      {
        ref: "mem",
        sourceKind: "room_memory",
        kind: "decision",
        title: "Current decision",
        snippet: text,
        workspaceId: s.owner.workspaceId,
        roomId: s.roomId,
        memoryId: memory.value.memoryId,
        versionId: memory.value.memoryId,
        status: "active",
        confirmedBy: s.owner.userId,
        recordedAt: at,
        validFrom: at,
        validTo: null,
        sources: [{ seq: s.requestSeq, at }],
      },
    ],
  });
  expect(posted.ok).toBe(true);
  const app = createApp(deps);
  const headers = await signIn(deps, "google", account);
  const path = `/rooms/${toPublicId("room", s.roomId)}/events`;
  const log = await expectJson(await app.request(path, { headers }), 200, RoomEventsResponse);
  const reply = log.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply?.type === "message.posted" && reply.payload.citations?.[0]).toMatchObject({
    sourceKind: "room_memory",
    versionId: toPublicId("memory", memory.value.memoryId),
    sources: [{ seq: s.requestSeq, at }],
  });
  const sourcePath = `${path}?after=${s.requestSeq - 1}&before=${s.requestSeq + 1}&limit=1`;
  const source = await expectJson(await app.request(sourcePath, { headers }), 200, RoomEventsResponse);
  expect(source.events[0]?.type === "message.posted" && source.events[0].payload.text).toBe(text);
  const foreign = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@other.test", name: "Eve" });
  const nonmember = await personIn(
    deps,
    s.owner.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  for (const other of [foreign, nonmember]) {
    await expectJson(await app.request(sourcePath, { headers: other.headers }), 404, Problem);
  }
});

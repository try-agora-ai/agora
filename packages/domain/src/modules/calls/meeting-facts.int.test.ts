import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { renameRoom } from "../rooms/index.ts";
import { saveCallInvite } from "./calls.repo.ts";
import { readMeetingFacts } from "./meeting-facts.ts";
import { receiveMeetingBotEvent } from "./receive-bot-event.ts";

// #1043: what a call's run is told of its meeting: when it started, who is in it now, and its title when an invite
// made it.

const ada = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "bea", email: "bea@globex.test", name: "Bea" };

const NOW = "2026-11-10T12:00:00.000Z";

const presence = (name: string, present: boolean) => ({
  kind: "presence" as const,
  botRef: "bot_1",
  present,
  participant: { name, ref: name },
});

// fails if: the start, the people in the meeting or the absence of a title are read wrong, or someone who left stays
it("a call started from the Room began when it was started, with whoever is in it now and no title", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices(), clock: { now: () => new Date(NOW) } });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines: [], end: false });
  for (const [name, present] of [
    ["Zoe", true],
    ["Ada", true],
    ["Bea", true],
    ["Zoe", false],
  ] as const) {
    await receiveMeetingBotEvent(deps, presence(name, present));
  }

  expect(await readMeetingFacts(deps, owner, callId)).toEqual({
    startedAt: new Date(NOW),
    present: ["Ada", "Bea"],
    title: null,
  });
});

// fails if: a call an invite scheduled reads as started when the invite arrived, or loses the event's title
it("a call an invite made began at the event's time and has the event's title", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices(), clock: { now: () => new Date(NOW) } });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines: [], end: false });
  const renamed = await renameRoom(deps, owner, { roomId, eventId: randomUUID(), name: "Meeting · Weekly sync" });
  if (!renamed.ok) throw new Error(renamed.error.code);
  const startsAt = new Date("2026-11-10T15:00:00.000Z");
  await saveCallInvite(deps.db, owner, {
    id: randomUUID(),
    agentId,
    uid: "event-1",
    sequence: 0,
    roomId,
    callId,
    startsAt,
    createdAt: new Date(NOW),
  });

  expect(await readMeetingFacts(deps, owner, callId)).toEqual({
    startedAt: startsAt,
    present: [],
    title: "Weekly sync",
  });
});

// fails if: a call of another workspace is read
it("a call of another workspace is not found", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices(), clock: { now: () => new Date(NOW) } });
  const mine = await roomWithAgent(deps, ada);
  const theirs = await roomWithAgent(deps, bea);
  const { callId } = await callWithLines(deps, mine.owner, { ...mine, lines: [], end: false });

  expect(await readMeetingFacts(deps, theirs.owner, callId)).toBeNull();
});

// fails if: the lines spoken before an invite's time, with the bot let in early, read as from before the meeting
it("a call an invite made that was spoken in before the event's time began at its first line", async () => {
  let now = new Date(NOW);
  const deps = makeTestDeps({ calls: fakeCallServices(), clock: { now: () => now } });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  now = new Date("2026-11-10T14:55:00.000Z");
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines: ["Early, hello."], end: false });
  now = new Date("2026-11-10T15:01:00.000Z");
  await saveCallInvite(deps.db, owner, {
    id: randomUUID(),
    agentId,
    uid: "event-1",
    sequence: 0,
    roomId,
    callId,
    startsAt: new Date("2026-11-10T15:00:00.000Z"),
    createdAt: new Date(NOW),
  });

  expect((await readMeetingFacts(deps, owner, callId))?.startedAt).toEqual(new Date("2026-11-10T14:55:00.000Z"));
});

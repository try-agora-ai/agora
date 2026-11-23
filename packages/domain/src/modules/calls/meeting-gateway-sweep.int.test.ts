import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { fakeCallMedia, recordingCallSessions } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { getActiveCall } from "./get-active-call.ts";
import {
  claimMeeting,
  endCallsWithoutGateway,
  queuedMeetingGateway,
  reportMeetingState,
} from "./meeting-gateway-queue.ts";
import { startCall } from "./start-call.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BOB = { subject: "bob", email: "bob@globex.test", name: "Bob" };
const MEET = "https://meet.google.com/abc-defg-hij";
const QUIET_MS = 5 * 60_000;

async function setup(account = ADA) {
  const recorded = recordingCallSessions();
  const base = makeTestDeps({ callMedia: fakeCallMedia(), calls: { sessions: recorded.sessions } });
  const deps = { ...base, meetingGateway: queuedMeetingGateway(base) };
  const { owner, roomId, agentId } = await roomWithAgent(deps, account);
  const start = async (meetingUrl?: string) => {
    const started = await startCall(deps, owner, {
      roomId,
      ...(meetingUrl !== undefined && { meetingUrl }),
      agentIds: [agentId],
      eventId: randomUUID(),
    });
    if (!started.ok) throw new Error(started.error.code);
    return started.value.callId;
  };
  /** The same dependencies, `ms` later. */
  const later = (ms: number) => ({ ...deps, clock: { now: () => new Date(base.clock.now().getTime() + ms) } });
  const ends = async () => {
    const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
    return events.filter((event) => event.type === "call.ended").map((event) => event.payload);
  };
  return { deps, owner, roomId, start, later, ends, told: recorded.told };
}

// fails if: a call whose gateway stopped reporting stays active (#1270), is not ended by the system with
// `meeting_failed`, or its workflow is not told
it("ends by the system an external call whose gateway stopped reporting, and frees the Room for another call", async () => {
  const { deps, owner, roomId, start, later, ends, told } = await setup();
  const callId = await start(MEET);
  expect((await claimMeeting(deps))?.callId).toBe(callId);
  await reportMeetingState(deps, { callId, state: "in_call" });

  await endCallsWithoutGateway(later(QUIET_MS - 1_000), { quietForMs: QUIET_MS });
  expect(await ends()).toEqual([]);

  await endCallsWithoutGateway(later(QUIET_MS + 1_000), { quietForMs: QUIET_MS });
  await endCallsWithoutGateway(later(QUIET_MS + 20_000), { quietForMs: QUIET_MS });
  expect(await ends()).toEqual([]);

  await endCallsWithoutGateway(later(QUIET_MS + 31_000), { quietForMs: QUIET_MS });
  expect(await ends()).toEqual([{ callId, reason: "meeting_failed" }]);
  expect(told.filter((entry) => entry.kind === "ended").map((entry) => entry.callId)).toEqual([callId]);
  expect(await getActiveCall(deps, owner, roomId)).toMatchObject({ ok: true, value: null });
  await start(MEET);
});

// fails if: the sweep counts the quiet from the call's start instead of from the gateway's last report
it("keeps a call whose gateway reported within the limit", async () => {
  const { deps, start, later, ends } = await setup();
  const callId = await start(MEET);
  await claimMeeting(deps);
  await reportMeetingState(later(QUIET_MS), { callId, state: "in_call" });

  await endCallsWithoutGateway(later(QUIET_MS + 60_000), { quietForMs: QUIET_MS });
  expect(await ends()).toEqual([]);
});

// fails if: a call seen without a gateway by one sweep is ended though the gateway took or reported on it before the
// next sweep (a replica takes the request between the sweep's two reads; no atomic step covers both)
it("keeps a call whose gateway reported between two sweeps", async () => {
  const { deps, start, later, ends } = await setup();
  const callId = await start(MEET);
  await claimMeeting(deps);

  await endCallsWithoutGateway(later(QUIET_MS + 1_000), { quietForMs: QUIET_MS });
  await reportMeetingState(later(QUIET_MS + 2_000), { callId, state: "in_call" });
  await endCallsWithoutGateway(later(QUIET_MS + 40_000), { quietForMs: QUIET_MS });
  await endCallsWithoutGateway(later(2 * QUIET_MS + 3_000), { quietForMs: QUIET_MS });
  expect(await ends()).toEqual([]);
});

// fails if: a call whose request still waits in the queue for a free gateway, or a call inside the Room, is ended
it("keeps a call still waiting in the queue and a call inside the Room", async () => {
  const waiting = await setup();
  await waiting.start(MEET);
  const inside = await setup(BOB);
  await inside.start();

  for (const ms of [QUIET_MS + 1_000, QUIET_MS + 40_000]) {
    await endCallsWithoutGateway(waiting.later(ms), { quietForMs: QUIET_MS });
    await endCallsWithoutGateway(inside.later(ms), { quietForMs: QUIET_MS });
  }
  expect(await waiting.ends()).toEqual([]);
  expect(await inside.ends()).toEqual([]);
});

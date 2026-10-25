import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { createRoom } from "./create-room.ts";
import { followRoom } from "./follow-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import {
  endAgentStep,
  readRoomLiveState,
  renewAgentStep,
  renewAgentWriting,
  startAgentStep,
  startAgentWriting,
  stopAgentWriting,
} from "./room-live.ts";

// #19, item 2: while a run works, every reader of the Room sees its agent writing. Ephemeral, in Redis only.

type TestDeps = ReturnType<typeof makeTestDeps>;
type Author = {
  type: "user" | "agent";
  id: string;
  step?: { kind: string; startedAtMs: number; agentId?: string };
};

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

const RUN_1 = "0199e5c2-7f3a-7b4c-8d5e-0000000000a1";
const RUN_2 = "0199e5c2-7f3a-7b4c-8d5e-0000000000a2";
const IRIS = "0199e5c2-7f3a-7b4c-8d5e-0000000000b1";

function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

/** Follows the Room as `reader` and records every list of who writes it is given. */
async function watchWriting(deps: TestDeps, reader: AuthContext, roomId: string) {
  const follow = await followRoom(deps, reader, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const lists: Author[][] = [];
  const waiters: Array<{ expected: string; resolve: () => void }> = [];
  follow.value.start({
    deliver: async () => undefined,
    end: async () => undefined,
    fail(_roomId, error) {
      throw error;
    },
    async typing(_roomId, authors) {
      lists.push(authors);
      for (const waiter of waiters) if (JSON.stringify(authors) === waiter.expected) waiter.resolve();
    },
  });
  return {
    lists,
    follow: follow.value,
    async until(list: Author[]) {
      if (JSON.stringify(lists.at(-1) ?? []) === JSON.stringify(list)) return;
      const reached = Promise.withResolvers<void>();
      waiters.push({ expected: JSON.stringify(list), resolve: reached.resolve });
      const timer = setTimeout(
        () => reached.reject(new Error(`never given ${JSON.stringify(list)}: ${JSON.stringify(lists)}`)),
        3_000,
      );
      try {
        await reached.promise;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// fails if: a member does not see the agent writing while its run works, or still sees it after the run ended
it("the members see the agent writing from the start of its run until it ends, and the log gets nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const view = await watchWriting(deps, owner, roomId);
  const run = { roomId, agentId, runId: RUN_1 };

  await startAgentWriting(deps, run);
  await view.until([{ type: "agent", id: agentId }]);
  await stopAgentWriting(deps, run);
  await view.until([]);

  expect(view.lists).toEqual([[{ type: "agent", id: agentId }], []]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
  await view.follow.stop();
});

// fails if: an Owner who reads the Room without being a member does not see the agent writing
it("an Owner who reads the Room without being a member sees the agent writing too", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const room = await createRoom(deps, member.auth, { name: "Design team" });
  if (!room.ok) throw new Error(room.error.code);
  const view = await watchWriting(deps, owner, room.value.id);

  await startAgentWriting(deps, { roomId: room.value.id, agentId, runId: RUN_1 });

  await view.until([{ type: "agent", id: agentId }]);
  await view.follow.stop();
});

// fails if: two runs of the same agent show it twice, or the first to end takes it off while the other still works;
// or two agents do not both show
it("an agent shows once while any of its runs works, beside another agent writing", async () => {
  const deps = makeTestDeps();
  const { roomId, agentId } = await roomWithAgent(deps, ada);
  const first = { roomId, agentId, runId: RUN_1 };
  const second = { roomId, agentId, runId: RUN_2 };
  const iris = { roomId, agentId: IRIS, runId: "0199e5c2-7f3a-7b4c-8d5e-0000000000a3" };

  await Promise.all([startAgentWriting(deps, first), startAgentWriting(deps, second), startAgentWriting(deps, iris)]);
  const both = (await readRoomLiveState(deps, roomId)).typing;
  await stopAgentWriting(deps, first);
  const stillOne = (await readRoomLiveState(deps, roomId)).typing;
  await stopAgentWriting(deps, second);

  expect(both).toEqual(
    [
      { type: "agent", id: agentId },
      { type: "agent", id: IRIS },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  expect(stillOne).toEqual(both);
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([{ type: "agent", id: IRIS }]);
});

// fails if: the signal of a run whose worker died stays forever, or a renewal does not keep it
it("the signal lasts 10 seconds unless renewed, and a renewal after it expired brings it back and is logged", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { roomId, agentId } = await roomWithAgent(deps, ada);
  const run = { roomId, agentId, runId: RUN_1 };
  const writing = [{ type: "agent", id: agentId }];

  await startAgentWriting(deps, run);
  clock.advance(8_000);
  await renewAgentWriting(deps, run);
  clock.advance(9_999);
  const renewed = (await readRoomLiveState(deps, roomId)).typing;
  clock.advance(1);
  const expired = (await readRoomLiveState(deps, roomId)).typing;
  await renewAgentWriting(deps, run);

  expect(renewed).toEqual(writing);
  expect(expired).toEqual([]);
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual(writing);
  expect(deps.logger.lines.filter((line) => line.msg === "agent writing signal expired before the run ended")).toEqual([
    expect.objectContaining({ runId: `run_${RUN_1}`, agentId: `agent_${agentId}`, roomId: `room_${roomId}` }),
  ]);
});

// fails if: a person who is not a member of the Room nor its workspace's Owner can follow it and see the agent
it("a person who cannot read the Room cannot follow it, so never sees the agent writing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const outsider = await personIn(deps, owner.workspaceId, bea, "member");

  const follow = await followRoom(deps, outsider.auth, { roomId });

  expect(follow).toEqual({ ok: false, error: { code: "room_not_found" } });
});

// #320: while its run searches the Library, the agent's line says so, and since when; ephemeral like the line itself.

// fails if: the step of a run is not shown with when it started, stays after it ended, or shows without the run
// writing (a worker that died)
it("a run's step shows on its agent while the run writes, from when it started, and goes when it ends", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const run = { roomId, agentId, runId: RUN_1 };
  const step = { ...run, step: "searching_library" as const, startedAtMs: Date.parse("2026-01-01T00:00:01.000Z") };

  await startAgentWriting(deps, run);
  clock.advance(1_000);
  await startAgentStep(deps, step);
  const searching = (await readRoomLiveState(deps, roomId)).typing;
  await endAgentStep(deps, step);
  const writing = (await readRoomLiveState(deps, roomId)).typing;
  // A run of the same agent whose writing is gone (its worker died) while the first one still writes.
  await startAgentStep(deps, { ...step, runId: RUN_2 });
  const otherRunGone = (await readRoomLiveState(deps, roomId)).typing;
  await startAgentStep(deps, step);
  clock.advance(10_000);
  const workerDied = (await readRoomLiveState(deps, roomId)).typing;

  expect(searching).toEqual([
    { type: "agent", id: agentId, step: { kind: "searching_library", startedAtMs: 1767225601000 } },
  ]);
  expect(writing).toEqual([{ type: "agent", id: agentId }]);
  expect(otherRunGone).toEqual([{ type: "agent", id: agentId }]);
  expect(workerDied).toEqual([]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

// fails if: a follower is not told when the step starts and ends
it("a member following the Room is told when the agent starts searching and when it goes back to writing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const view = await watchWriting(deps, owner, roomId);
  const run = { roomId, agentId, runId: RUN_1 };
  const step = { ...run, step: "searching_library" as const, startedAtMs: 1767225601000 };

  await startAgentWriting(deps, run);
  await view.until([{ type: "agent", id: agentId }]);
  await startAgentStep(deps, step);
  await view.until([{ type: "agent", id: agentId, step: { kind: "searching_library", startedAtMs: 1767225601000 } }]);
  await endAgentStep(deps, step);
  await view.until([{ type: "agent", id: agentId }]);
  await view.follow.stop();
});

// #385: while its run waits for another run, the agent's line says for which agent, as long as the wait lasts.

// fails if: the waiting step does not carry the agent waited for, expires after a minute while the wait renews it, or
// stays after the wait ended
it("a run waiting for another shows the agent it waits for, for as long as the wait renews it", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const run = { roomId, agentId, runId: RUN_1 };
  const step = { ...run, step: "waiting_for_run" as const, agentWaitedFor: IRIS, startedAtMs: 1767225601000 };

  await startAgentWriting(deps, run);
  await startAgentStep(deps, step);
  const waiting = (await readRoomLiveState(deps, roomId)).typing;
  // Four minutes of a wait, its run writing and the wait renewing its step every two seconds.
  for (let beat = 0; beat < 120; beat++) {
    clock.advance(2_000);
    await renewAgentWriting(deps, run);
    await renewAgentStep(deps, step);
  }
  const stillWaiting = (await readRoomLiveState(deps, roomId)).typing;
  await endAgentStep(deps, step);
  const writing = (await readRoomLiveState(deps, roomId)).typing;

  const shown = {
    type: "agent",
    id: agentId,
    step: { kind: "waiting_for_run", agentId: IRIS, startedAtMs: 1767225601000 },
  };
  expect(waiting).toEqual([shown]);
  expect(stillWaiting).toEqual([shown]);
  expect(writing).toEqual([{ type: "agent", id: agentId }]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

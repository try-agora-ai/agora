import { expect, it } from "vitest";
import { checkBeforePost } from "./check-before-post.ts";
import type { RunRecord } from "./runs.repo.ts";

const runWith = (permissionsVersion: number | null): RunRecord => ({
  id: "0199f0a0-0000-7000-8000-000000000001",
  workspaceId: "0199f0a0-0000-7000-8000-000000000002",
  roomId: "0199f0a0-0000-7000-8000-000000000003",
  agentId: "0199f0a0-0000-7000-8000-000000000004",
  agentVersionId: "0199f0a0-0000-7000-8000-000000000005",
  triggerSeq: 3,
  requestedBy: "0199f0a0-0000-7000-8000-000000000006",
  status: "working",
  createdAt: new Date("2026-10-23T12:00:00.000Z"),
  outcome: null,
  stoppedBy: null,
  retryOf: null,
  permissionsVersion,
  originCollectionIds: null,
});

// fails if: G5 releases a reply generated with a version of the Room's permissions that is no longer the current one,
// takes the run's last version for the one the reply was generated with, or redoes a run that started before #305
// and never recorded one
it.each([
  { run: 2, reply: 2, room: 2, decision: { decision: "release" } },
  { run: 0, reply: 0, room: 0, decision: { decision: "release" } },
  { run: 2, reply: 2, room: 3, decision: { decision: "redo", reason: "permissions_changed" } },
  { run: 0, reply: 0, room: 1, decision: { decision: "redo", reason: "permissions_changed" } },
  { run: 3, reply: 3, room: 2, decision: { decision: "redo", reason: "permissions_changed" } },
  // A redone generation moved the run to the Room's version; the reply is still the older generation's.
  { run: 3, reply: 2, room: 3, decision: { decision: "redo", reason: "permissions_changed" } },
  { run: null, reply: null, room: 5, decision: { decision: "release" } },
] as const)(
  "a reply generated with version $reply, of a run at $run, posting where the Room is at $room: $decision.decision",
  ({ run, reply, room, decision }) => {
    expect(
      checkBeforePost(
        runWith(run),
        { text: "We ship on Friday.", permissionsVersion: reply },
        { permissionsVersion: room, citedOutside: 0 },
      ),
    ).toEqual(decision);
  },
);

// fails if: G4 releases a reply citing a document outside the Room's slices now, gives a change of permissions a lower
// rank than a citation outside (the version moved, so the slices the citations were checked against are another
// version's), or tries to redo a run begun before #305, which its workflow cannot generate again
it.each([
  { case: "every citation inside", run: 2, reply: 2, room: 2, outside: 0, decision: { decision: "release" } },
  {
    case: "one citation outside",
    run: 2,
    reply: 2,
    room: 2,
    outside: 1,
    decision: { decision: "redo", reason: "citation_outside_room" },
  },
  {
    case: "every citation outside",
    run: 0,
    reply: 0,
    room: 0,
    outside: 3,
    decision: { decision: "redo", reason: "citation_outside_room" },
  },
  {
    case: "a citation outside and the version moved",
    run: 2,
    reply: 2,
    room: 3,
    outside: 1,
    decision: { decision: "redo", reason: "permissions_changed" },
  },
  {
    case: "a citation outside, in a run begun before #305",
    run: null,
    reply: null,
    room: 4,
    outside: 1,
    decision: { decision: "hold", reason: "citation_outside_room" },
  },
] as const)("G4: $case: $decision.decision", ({ run, reply, room, outside, decision }) => {
  expect(
    checkBeforePost(
      runWith(run),
      { text: "We ship on Friday.", permissionsVersion: reply },
      { permissionsVersion: room, citedOutside: outside },
    ),
  ).toEqual(decision);
});

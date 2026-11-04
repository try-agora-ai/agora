import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { setAgentPermission } from "../identity/index.ts";
import { addRoomAgent, addRoomMember, createRoom, findRoomAgentStatus } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

async function disjointRooms() {
  let time = Date.parse("2026-11-04T13:00:00Z");
  const deps = makeTestDeps({
    clock: {
      now: () => {
        time += 1_000;
        return new Date(time);
      },
    },
  });
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const recipient = (
    await personIn(deps, owner.workspaceId, { subject: "bob", email: "bob@acme.test", name: "Bob" }, "member")
  ).auth;
  const editor = (
    await personIn(deps, owner.workspaceId, { subject: "eva", email: "eva@acme.test", name: "Eva" }, "member")
  ).auth;
  expect((await setAgentPermission(deps, owner, { userId: editor.userId, allowed: true })).ok).toBe(true);
  const collection = async (name: string) => {
    const result = await createCollection(deps, owner, { name, items: [] });
    if (!result.ok) throw new Error(result.error.code);
    return result.value.id;
  };
  const [edited, shared, missing] = [
    await collection("Edited"),
    await collection("Shared"),
    await collection("Missing"),
  ];
  // The grant to the recipient is older than the editor's: acquiring all of them for update closes the cycle.
  for (const [collectionId, userId] of [
    [edited, recipient.userId],
    [edited, editor.userId],
    [shared, editor.userId],
    [shared, recipient.userId],
    [missing, editor.userId],
  ] as const)
    expect((await grantAccess(deps, owner, { collectionId, userId })).ok).toBe(true);
  const atlas = await createAgent(deps, editor, { ...ATLAS, collectionIds: [] });
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [] });
  if (!atlas.ok || !scout.ok) throw new Error("missing agents");
  const room = async (name: string, members: AuthContext[], agentId: string) => {
    const result = await createRoom(deps, owner, { name });
    if (!result.ok) throw new Error(result.error.code);
    for (const member of members) {
      expect(
        (
          await addRoomMember(
            deps,
            owner,
            {
              roomId: result.value.id,
              eventId: randomUUID(),
              userId: member.userId,
            },
            entryAccess,
          )
        ).ok,
      ).toBe(true);
    }
    expect((await addRoomAgent(deps, owner, { roomId: result.value.id, eventId: randomUUID(), agentId })).ok).toBe(
      true,
    );
    return result.value.id;
  };
  await room("Editing", [recipient], atlas.value.id);
  const waitingRoom = await room("Waiting", [recipient, editor], scout.value.id);
  expect(
    (await editAgent(deps, owner, scout.value.id, { ...ATLAS, name: "Scout", collectionIds: [shared, missing] })).ok,
  ).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, waitingRoom, scout.value.id)).toBe("suspended");
  return {
    deps,
    owner,
    recipient,
    editor,
    edited,
    missing,
    agentId: atlas.value.id,
    waitingAgentId: scout.value.id,
    waitingRoom,
  };
}

const grant = (setup: Awaited<ReturnType<typeof disjointRooms>>) =>
  grantAccess(setup.deps, setup.owner, {
    collectionId: setup.missing,
    userId: setup.recipient.userId,
  });

// fails if: a grant holds the recipient's older grant for update while waiting for the editor's shared grants
it("a grant returns an agent while a member's edit in a disjoint Room waits between its grant reads", async () => {
  const setup = await disjointRooms();
  const resume = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const parked = {
    ...setup.deps,
    agentRooms: {
      ...setup.deps.agentRooms,
      async applyKnowledge(...args: Parameters<TestDeps["agentRooms"]["applyKnowledge"]>) {
        reached.resolve();
        await resume.promise;
        return setup.deps.agentRooms.applyKnowledge(...args);
      },
    },
  };
  const editing = editAgent(parked, setup.editor, setup.agentId, { ...ATLAS, collectionIds: [setup.edited] });
  editing.catch(() => undefined);
  let granting: { pending: ReturnType<typeof grantAccess> };
  try {
    await reached.promise;
    granting = await startAndWait(1, () => grant(setup));
  } finally {
    resume.resolve();
  }
  const results = await Promise.allSettled([editing, granting.pending]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(results.map((result) => result.status === "fulfilled" && result.value.ok)).toEqual([true, true]);
  expect(await findRoomAgentStatus(setup.deps.db, setup.owner, setup.waitingRoom, setup.waitingAgentId)).toBe("active");
});

// fails if: the disjoint-Room race still deadlocks at natural timing, without the deterministic test's barrier
it.each(Array.from({ length: 60 }, (_, index) => index + 1))(
  "an edit and a grant in disjoint Rooms both complete without a barrier, attempt %i",
  async () => {
    const setup = await disjointRooms();
    const results = await Promise.all([
      editAgent(setup.deps, setup.editor, setup.agentId, { ...ATLAS, collectionIds: [setup.edited] }),
      grant(setup),
    ]);
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    expect(await findRoomAgentStatus(setup.deps.db, setup.owner, setup.waitingRoom, setup.waitingAgentId)).toBe(
      "active",
    );
  },
);

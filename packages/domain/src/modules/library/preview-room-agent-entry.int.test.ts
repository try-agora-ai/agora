import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS, memberOfRoom } from "../../testing/runs.ts";
import { archiveAgent, createAgent } from "../agents/index.ts";
import { createRoom } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { previewRoomAgentEntry } from "./preview-room-agent-entry.ts";
import { removeCollection } from "./remove-collection.ts";

// #945: before an admin confirms adding an agent to a Room, they learn who in it cannot read what the agent knows.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@acme.test", name: "Linus" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** Acme's Room "People ops", of Ada (Owner, admin), Grace (reads People) and Linus (does not); HR knows People. */
async function peopleOps(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const people = await createCollection(deps, owner, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  const room = await createRoom(deps, owner, { name: "People ops" });
  if (!room.ok) throw new Error(room.error.code);
  const reader = await memberOfRoom(deps, owner, room.value.id, grace);
  await grantAccess(deps, owner, { collectionId: people.value.id, userId: reader.userId });
  const outsider = await memberOfRoom(deps, owner, room.value.id, linus);
  const hr = await createAgent(deps, owner, { ...ATLAS, name: "HR assistant", collectionIds: [people.value.id] });
  const atlas = await createAgent(deps, owner, ATLAS);
  if (!hr.ok || !atlas.ok) throw new Error("agents not created");
  return {
    owner,
    reader,
    outsider,
    roomId: room.value.id,
    peopleId: people.value.id,
    hr: hr.value.id,
    atlas: atlas.value.id,
  };
}

const preview = (deps: TestDeps, auth: AuthContext, roomId: string, agentId: string) =>
  previewRoomAgentEntry(deps, auth, { roomId, agentId });

// fails if: the admin is not told who in the Room cannot read what the agent knows, an agent without a restricted
// Collection is said to leave someone out, or the Owner's own access is counted
it("the admin learns who in the Room cannot read what the agent knows, and nobody for an agent without a restricted one", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, peopleId, hr, atlas } = await peopleOps(deps);

  expect(await preview(deps, owner, roomId, hr)).toEqual({
    ok: true,
    value: {
      missingAccess: [
        {
          userId: outsider.userId,
          name: "Linus",
          collections: [{ id: peopleId, name: "People" }],
          hiddenCollectionCount: 0,
        },
      ],
    },
  });
  expect(await preview(deps, owner, roomId, atlas)).toEqual({ ok: true, value: { missingAccess: [] } });
});

// fails if: a member who is not the Room's admin, someone of another workspace, or an admin who does not see the
// agent learns anything about it
it("only an admin who sees the agent previews it; the others get the Room or the agent as not found", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, reader, roomId, hr } = await peopleOps(deps);
  const { auth: other } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const own = await createRoom(deps, outsider, { name: "Linus's" });
  if (!own.ok) throw new Error(own.error.code);

  expect(await preview(deps, reader, roomId, hr)).toEqual({ ok: false, error: { code: "not_room_admin" } });
  expect(await preview(deps, other, roomId, hr)).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await preview(deps, outsider, own.value.id, hr)).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(await preview(deps, owner, roomId, roomId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
});

// fails if: a restricted Collection removed while the agent was archived keeps an admin who never read it from
// previewing the agent, or is counted as missing
it("a Collection removed while the agent was archived neither hides the agent nor is missing", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, peopleId, hr } = await peopleOps(deps);
  expect((await archiveAgent(deps, owner, hr)).ok).toBe(true);
  expect((await removeCollection(deps, owner, peopleId)).ok).toBe(true);
  const own = await createRoom(deps, outsider, { name: "Linus's" });
  if (!own.ok) throw new Error(own.error.code);

  expect(await preview(deps, outsider, own.value.id, hr)).toEqual({ ok: true, value: { missingAccess: [] } });
});

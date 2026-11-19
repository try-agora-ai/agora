import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentBringingIn, agentKnows, linkedByAdminBefore } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { removeRoomAgent } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { listRoomCollections } from "./list-room-collections.ts";
import { retireRoomCollections } from "./retire-room-collections.ts";

// #248, #758 (ADR-0082): whoever reads the Room lists the Collections its agents bring; nobody links one to it.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function scenario(deps: ReturnType<typeof makeTestDeps>) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const created = await createCollection(deps, owner, { name: "Sales playbook", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  await agentKnows(deps, owner, agentId, [created.value.id]);
  return { owner, roomId, agentId, collectionId: created.value.id };
}

// fails if: a member of the Room does not list a Collection its agent brought, or lists one an admin linked before the
// knowledge moved to the agents once it is retired
it("a member lists the Collections the Room's agents bring, and not an admin's old link once it is retired", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await scenario(deps);
  const member = await memberOfRoom(deps, owner, roomId, cal);
  const old = await createCollection(deps, owner, { name: "Old pricing", items: [] });
  if (!old.ok) throw new Error(old.error.code);
  await linkedByAdminBefore(deps, owner, roomId, old.value.id, "Old pricing");
  await retireRoomCollections(deps);

  const listed = await listRoomCollections(deps, member, roomId);

  expect(listed.ok && listed.value.map((collection) => collection.name)).toEqual(["Sales playbook"]);
});

// fails if: a person who does not read the Room, or one of another workspace, gets its Collections
it("whoever does not read the Room gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await scenario(deps);
  const outsider = await personIn(deps, owner.workspaceId, dan, "member");
  const other = await ownerOfNewWorkspace(deps, zed, "Globex");

  expect(codeOf(await listRoomCollections(deps, outsider.auth, roomId))).toBe("room_not_found");
  expect(codeOf(await listRoomCollections(deps, other.auth, roomId))).toBe("room_not_found");
});

// fails if: a Collection of the Room does not say which of its agents brought it, names one that left, or merges two
it("each Collection of the Room says which of its agents brought it, for the Knowledge panel", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, collectionId } = await scenario(deps);
  const pricing = await createCollection(deps, owner, { name: "Pricing", items: [] });
  if (!pricing.ok) throw new Error(pricing.error.code);
  const scout = await agentBringingIn(deps, owner, roomId, [collectionId, pricing.value.id]);
  if (!scout.added.ok) throw new Error(scout.added.error.code);
  const gone = await agentBringingIn(deps, owner, roomId, [pricing.value.id]);
  const left = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: gone.agentId });
  if (!left.ok) throw new Error(left.error.code);

  const listed = await listRoomCollections(deps, owner, roomId);

  expect(
    listed.ok && listed.value.map((collection) => [collection.name, [...collection.agentIds].sort()]),
  ).toEqual([
    ["Pricing", [scout.agentId]],
    ["Sales playbook", [agentId, scout.agentId].sort()],
  ]);
});

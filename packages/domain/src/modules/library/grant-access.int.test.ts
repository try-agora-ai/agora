import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { listAccessEntries } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listGrants } from "./list-grants.ts";
import { renameCollection } from "./rename-collection.ts";
import { revokeAccess } from "./revoke-access.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A clock one second further at each reading: the entries of a test then have an order of their own. */
function tickingClock() {
  let at = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    now: () => {
      at += 1000;
      return new Date(at);
    },
  };
}

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

async function ownerWithCollection(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const created = await createCollection(deps, owner.auth, { name: "Sales", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return { owner, member, collectionId: created.value.id };
}

// fails if: granting or revoking writes no entry to the log of audit, or one without its author, person or Collection
it("granting and revoking each write an entry to the log of audit, with the author, the person and the Collection", async () => {
  const deps = makeTestDeps({ clock: tickingClock() });
  const { owner, member, collectionId } = await ownerWithCollection(deps);

  expect(await grantAccess(deps, owner.auth, { collectionId, userId: member.auth.userId })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 0 },
  });
  expect(await revokeAccess(deps, owner.auth, { collectionId, userId: member.auth.userId })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 0 },
  });

  const entries = await listAccessEntries(deps.db, owner.auth, collectionId);
  expect(entries.map(({ type, actorId, subjectId }) => ({ type, actorId, subjectId }))).toEqual([
    { type: "access.granted", actorId: owner.auth.userId, subjectId: member.auth.userId },
    { type: "access.revoked", actorId: owner.auth.userId, subjectId: member.auth.userId },
  ]);
  const lines = deps.logger.lines.filter((line) => line.msg === "access granted" || line.msg === "access revoked");
  expect(lines.map((line) => [line.msg, line.subjectId, line.collectionId, line.activeGrants])).toEqual([
    ["access granted", `user_${member.auth.userId}`, `collection_${collectionId}`, 1],
    ["access revoked", `user_${member.auth.userId}`, `collection_${collectionId}`, 0],
  ]);
});

// fails if: granting twice writes a second grant or entry, or revoking an access nobody has writes an entry
it("granting an access the person has, or revoking one they do not have, changes nothing and writes nothing", async () => {
  const deps = makeTestDeps({ clock: tickingClock() });
  const { owner, member, collectionId } = await ownerWithCollection(deps);
  const input = { collectionId, userId: member.auth.userId };

  await grantAccess(deps, owner.auth, input);
  expect(await grantAccess(deps, owner.auth, input)).toEqual({ ok: true, value: { granted: false, reinstated: 0 } });
  await revokeAccess(deps, owner.auth, input);
  expect(await revokeAccess(deps, owner.auth, input)).toEqual({ ok: true, value: { revoked: false, suspended: 0 } });

  const entries = await listAccessEntries(deps.db, owner.auth, collectionId);
  expect(entries.map((entry) => entry.type)).toEqual(["access.granted", "access.revoked"]);
});

// fails if: simultaneous grants to the same person leave two active grants or two entries
it("five simultaneous grants to the same person leave one grant and one entry", async () => {
  const deps = makeTestDeps();
  const { owner, member, collectionId } = await ownerWithCollection(deps);

  // The workspace row is held until all five wait on it: they then meet at the Collection's row together.
  const pending = await holdingWorkspace(owner.auth.workspaceId, async () => {
    const started = [];
    for (let n = 1; n <= 5; n++) {
      const grant = () => grantAccess(deps, owner.auth, { collectionId, userId: member.auth.userId });
      started.push(await startAndWait(n, grant));
    }
    return started.map((operation) => operation.pending);
  });
  const results = await Promise.all(pending);

  expect(results.filter((result) => result.ok && result.value.granted)).toHaveLength(1);
  expect(results.filter((result) => !result.ok)).toEqual([]);
  expect((await listAccessEntries(deps.db, owner.auth, collectionId)).map((entry) => entry.type)).toEqual([
    "access.granted",
  ]);
  const grants = await listGrants(deps, owner.auth, collectionId);
  expect(grants.ok && grants.value.map((grant) => grant.userId)).toEqual([member.auth.userId]);
});

// fails if: access is granted to someone outside the workspace
it("access goes only to a person of the workspace", async () => {
  const deps = makeTestDeps();
  const { owner, collectionId } = await ownerWithCollection(deps);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");

  expect(await grantAccess(deps, owner.auth, { collectionId, userId: globex.auth.userId })).toEqual({
    ok: false,
    error: { code: "person_not_found" },
  });
  expect(await listAccessEntries(deps.db, owner.auth, collectionId)).toEqual([]);
});

// fails if: a member grants, revokes or lists the grants of a Collection
it("a member neither grants, revokes nor lists who has access: forbidden when they see it, not found otherwise", async () => {
  const deps = makeTestDeps();
  const { owner, member, collectionId } = await ownerWithCollection(deps);
  const other = await personIn(deps, owner.auth.workspaceId, alan, "member");
  const hidden = await createCollection(deps, owner.auth, { name: "Finance", items: [] });
  if (!hidden.ok) throw new Error(hidden.error.code);
  await grantAccess(deps, owner.auth, { collectionId, userId: member.auth.userId });

  const forbidden = { ok: false, error: { code: "forbidden" } };
  const notFound = { ok: false, error: { code: "collection_not_found" } };
  expect(await grantAccess(deps, member.auth, { collectionId, userId: other.auth.userId })).toEqual(forbidden);
  expect(await revokeAccess(deps, member.auth, { collectionId, userId: member.auth.userId })).toEqual(forbidden);
  expect(await listGrants(deps, member.auth, collectionId)).toEqual(forbidden);
  expect(await grantAccess(deps, member.auth, { collectionId: hidden.value.id, userId: member.auth.userId })).toEqual(
    notFound,
  );
  expect(await listGrants(deps, member.auth, hidden.value.id)).toEqual(notFound);

  const entries = await listAccessEntries(deps.db, owner.auth, collectionId);
  expect(entries.map((entry) => [entry.type, entry.subjectId])).toEqual([["access.granted", member.auth.userId]]);
});

// fails if: the list of who has access misses a person, keeps a revoked one or loses who granted it
it("an Owner lists who has access, with who granted it, and a revoked person leaves the list", async () => {
  const deps = makeTestDeps({ clock: tickingClock() });
  const { owner, member, collectionId } = await ownerWithCollection(deps);
  const other = await personIn(deps, owner.auth.workspaceId, alan, "member");
  await grantAccess(deps, owner.auth, { collectionId, userId: member.auth.userId });
  await grantAccess(deps, owner.auth, { collectionId, userId: other.auth.userId });
  await revokeAccess(deps, owner.auth, { collectionId, userId: member.auth.userId });

  const grants = await listGrants(deps, owner.auth, collectionId);

  expect(grants.ok && grants.value.map((grant) => ({ name: grant.name, grantedBy: grant.grantedBy.name }))).toEqual([
    { name: "Alan", grantedBy: "Ada" },
  ]);
});

// fails if: changing an existing grant creates another access, omits audit, silently demotes a maintainer or preserves management after demotion
it.each(["open", "restricted"] as const)(
  "an existing %s grant changes role with audit, keeps one access and loses only management when demoted",
  async (audience) => {
    const deps = makeTestDeps({ clock: tickingClock() });
    const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
    const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
    const created = await createCollection(deps, owner, { name: "People", items: [], audience });
    if (!created.ok) throw new Error(created.error.code);
    const input = { collectionId: created.value.id, userId: member.userId };
    const audit = async () =>
      (await listAccessEntries(deps.db, owner, input.collectionId)).map(({ type, actorId, subjectId }) => ({
        type,
        actorId,
        subjectId,
      }));
    const assignment = { type: "access.granted", actorId: owner.userId, subjectId: member.userId };
    const unchanged = { ok: true, value: { granted: false, reinstated: 0 } };

    expect(await grantAccess(deps, owner, input)).toEqual({ ok: true, value: { granted: true, reinstated: 0 } });
    expect(await grantAccess(deps, owner, { ...input, role: "reader" })).toEqual(unchanged);
    expect(await audit()).toEqual([assignment]);
    expect(await grantAccess(deps, owner, { ...input, role: "maintainer" })).toEqual(unchanged);
    expect(await getCollection(deps, member, input.collectionId)).toMatchObject({
      ok: true,
      value: { canManage: true },
    });
    expect(await audit()).toEqual([assignment, assignment]);
    expect(await grantAccess(deps, owner, { ...input, role: "maintainer" })).toEqual(unchanged);
    expect(await grantAccess(deps, owner, input)).toEqual(unchanged);
    expect(await getCollection(deps, member, input.collectionId)).toMatchObject({
      ok: true,
      value: { canManage: true },
    });
    expect(await audit()).toEqual([assignment, assignment]);
    expect(await grantAccess(deps, owner, { ...input, role: "reader" })).toEqual(unchanged);
    expect(await getCollection(deps, member, input.collectionId)).toMatchObject({
      ok: true,
      value: { canManage: false },
    });
    expect(await renameCollection(deps, member, input.collectionId, "Denied")).toEqual({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await audit()).toEqual([assignment, assignment, assignment]);
    const grants = await listGrants(deps, owner, input.collectionId);
    expect(grants.ok && grants.value.map(({ userId, role }) => ({ userId, role }))).toEqual([
      { userId: member.userId, role: "reader" },
    ]);
    expect(deps.logger.lines.filter((line) => line.msg === "access granted").map((line) => line.activeGrants)).toEqual([
      1,
    ]);
  },
);

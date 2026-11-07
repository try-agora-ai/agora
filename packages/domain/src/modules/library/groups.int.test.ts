import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps, unreachableDb } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { removeFromWorkspace } from "../rooms/index.ts";
import { createGroup, listGroups, renameGroup } from "./groups.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

function must<T>(result: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

async function newGroup(deps: TestDeps, owner: AuthContext, name: string) {
  return must(await createGroup(deps, owner, { name })).id;
}

const namesOf = async (deps: TestDeps, owner: AuthContext) =>
  must(await listGroups(deps, owner)).map((group) => group.name);

async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, cal, "member");
  return { ada: owner.auth, cal: member.auth };
}

// fails if: a created group is not listed with what it was given, or the list is not by name in any case
it("an Owner creates groups, listed by name in any case", async () => {
  const now = new Date("2026-11-07T10:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { ada } = await scenario(deps);

  const created = must(await createGroup(deps, ada, { name: "sales" }));
  must(await createGroup(deps, ada, { name: "Accounts" }));

  expect(created).toEqual({ id: expect.any(String), name: "sales", createdAt: now });
  expect(must(await listGroups(deps, ada))).toEqual([
    { id: expect.any(String), name: "Accounts", createdAt: now },
    { id: created.id, name: "sales", createdAt: now },
  ]);
});

// fails if: a Manager is refused groups (ADR-0107), or a member or a person who left creates, renames or lists them
it("an Owner or a Manager manages groups; a member and a person who left get forbidden", async () => {
  const deps = makeTestDeps();
  const { ada, cal } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");

  for (const person of [cal]) {
    expect(codeOf(await createGroup(deps, person, { name: "Mine" }))).toBe("forbidden");
    expect(codeOf(await renameGroup(deps, person, { groupId: team, name: "Mine" }))).toBe("forbidden");
    expect(codeOf(await listGroups(deps, person))).toBe("forbidden");
  }
  const manager = (await personIn(deps, ada.workspaceId, linus, "manager")).auth;
  const theirs = must(await createGroup(deps, manager, { name: "Managed" })).id;
  expect(codeOf(await renameGroup(deps, manager, { groupId: theirs, name: "Managed well" }))).toBe("ok");
  expect(await namesOf(deps, manager)).toEqual(["Managed well", "Sales team"]);
  must(await removeFromWorkspace(deps, ada, { userId: cal.userId }));
  expect(codeOf(await createGroup(deps, cal, { name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await renameGroup(deps, cal, { groupId: team, name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await listGroups(deps, cal))).toBe("forbidden");
  expect(await namesOf(deps, ada)).toEqual(["Managed well", "Sales team"]);
});

// fails if: two active groups share a name in any case, a rename to its own name writes, or a group renames to another's
it("an active group's name is unique in any case; renaming to the same name changes nothing", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const other = await newGroup(deps, ada, "Support");

  expect(codeOf(await createGroup(deps, ada, { name: "SALES TEAM" }))).toBe("group_name_taken");
  expect(codeOf(await renameGroup(deps, ada, { groupId: other, name: "sales team" }))).toBe("group_name_taken");
  expect(await renameGroup(deps, ada, { groupId: team, name: "Sales team" })).toEqual({
    ok: true,
    value: { renamed: false },
  });
  // A group keeps its own name in other capitals.
  expect(await renameGroup(deps, ada, { groupId: team, name: "SALES TEAM" })).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await renameGroup(deps, ada, { groupId: other, name: "Customer care" })).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await namesOf(deps, ada)).toEqual(["Customer care", "SALES TEAM"]);
});

// fails if: a workspace lists or renames another's group, or its names collide with another's
it("groups stay in their workspace", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const globex = (await ownerOfNewWorkspace(deps, linus, "Globex")).auth;

  const theirs = await newGroup(deps, globex, "Sales team");
  expect(must(await listGroups(deps, globex)).map((group) => group.id)).toEqual([theirs]);
  expect(codeOf(await renameGroup(deps, globex, { groupId: team, name: "Mine" }))).toBe("group_not_found");
  expect(await namesOf(deps, ada)).toEqual(["Sales team"]);
});

// fails if: two creations or renames to one name at once both succeed, or the loser gets an error instead of the code
it("two creations, or two renames, with the same name at once: one succeeds, the other gets group_name_taken", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const first = await newGroup(deps, ada, "One");
  const second = await newGroup(deps, ada, "Two");

  // Both pass the readable check while the workspace row is held, and meet at the unique index.
  const pending = await holdingWorkspace(ada.workspaceId, async () => {
    const started = [];
    started.push(await startAndWait(1, () => createGroup(deps, ada, { name: "Same" })));
    started.push(await startAndWait(2, () => createGroup(deps, ada, { name: "same" })));
    started.push(await startAndWait(3, () => renameGroup(deps, ada, { groupId: first, name: "Other" })));
    started.push(await startAndWait(4, () => renameGroup(deps, ada, { groupId: second, name: "OTHER" })));
    return started.map((operation) => operation.pending);
  });
  const codes = (await Promise.all(pending)).map(codeOf);

  expect([codes.slice(0, 2).sort(), codes.slice(2).sort()]).toEqual([
    ["group_name_taken", "ok"],
    ["group_name_taken", "ok"],
  ]);
  expect((await namesOf(deps, ada)).length).toBe(3);
});

// fails if: a change of a group writes no log line, one without its ids, one with its name (ADR-0014), or a refused
// creation or a rename that changed nothing writes one
it("creating and renaming a group each write one log line with ids only", async () => {
  const deps = makeTestDeps();
  const { ada, cal } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  expect(codeOf(await createGroup(deps, cal, { name: "Refused" }))).toBe("forbidden");
  must(await renameGroup(deps, ada, { groupId: team, name: "Revenue" }));
  must(await renameGroup(deps, ada, { groupId: team, name: "Revenue" }));
  expect(codeOf(await createGroup(deps, ada, { name: "Revenue" }))).toBe("group_name_taken");

  const ids = { groupId: `group_${team}`, workspaceId: `workspace_${ada.workspaceId}`, actorId: `user_${ada.userId}` };
  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("group "));
  expect(lines.map(({ msg, groupId, workspaceId, actorId }) => ({ msg, groupId, workspaceId, actorId }))).toEqual([
    { msg: "group created", ...ids },
    { msg: "group renamed", ...ids },
  ]);
  expect(JSON.stringify(lines)).not.toContain("Revenue");
});

// fails if: a failure that is not the unique index of the names is answered as a taken name instead of failing loudly
it("a database that does not answer makes creating and renaming fail, not answer group_name_taken", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const down = { ...deps, db: unreachableDb() };

  await expect(createGroup(down, ada, { name: "Other" })).rejects.toThrow();
  await expect(renameGroup(down, ada, { groupId: team, name: "Other" })).rejects.toThrow();
});

import { readFileSync } from "node:fs";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { getGovernance, setAgentCreation } from "./governance.ts";
import { invitePerson } from "./invite-person.ts";
import { listMembers } from "./list-members.ts";
import { setAgentPermission } from "./set-agent-permission.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// fails if: a new workspace does not start with Everyone, or one Owner's choice reaches another workspace
it("a new workspace starts with Everyone, and an Owner's change stays in their workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  expect(await getGovernance(deps, acme.auth)).toEqual({ ok: true, value: { agentCreation: "everyone" } });

  const changed = await setAgentCreation(deps, acme.auth, "owners");

  expect(changed).toEqual({ ok: true, value: { agentCreation: "owners" } });
  expect(await getGovernance(deps, acme.auth)).toEqual({ ok: true, value: { agentCreation: "owners" } });
  expect(await getGovernance(deps, globex.auth)).toEqual({ ok: true, value: { agentCreation: "everyone" } });
  expect(deps.logger.lines.filter((line) => line.msg === "audit")).toEqual([
    expect.objectContaining({
      action: "workspace.agent_creation_changed",
      actorId: toPublicId("user", acme.auth.userId),
      subjectId: toPublicId("workspace", acme.auth.workspaceId),
      to: "owners",
    }),
  ]);
});

// fails if: a member reads or changes Governance, or a member's refused change still lands
it("a member neither reads nor changes Governance", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  expect(await getGovernance(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await setAgentCreation(deps, member.auth, "owners")).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await getGovernance(deps, owner.auth)).toEqual({ ok: true, value: { agentCreation: "everyone" } });
  expect(deps.logger.lines.filter((line) => line.msg === "audit")).toEqual([]);
});

// fails if: a session pointing at a workspace that does not exist reads a Governance
it("an Owner's session for a workspace that does not exist reads no Governance", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const gone = { ...owner.auth, workspaceId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3ff" };

  expect(await getGovernance(deps, gone)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: Members shows Everyone instead of the per-person permission, which People keeps beside Governance
it("with Everyone, Members still shows who an Owner allowed, person by person", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.auth.workspaceId, grace, "member");

  const members = await listMembers(deps, owner.auth);

  expect(members.ok && members.value.members.map((member) => [member.name, member.canCreateAgents])).toEqual([
    ["Ada", true],
    ["Grace", false],
  ]);
});

// fails if: the audit names a person, an invite or the workspace by another kind of public id
it("the audit names each subject by its own kind of public id", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  const invited = await invitePerson(deps, owner.auth, { email: "linus@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  await setAgentCreation(deps, owner.auth, "owners");

  const subjects = deps.logger.lines.filter((line) => line.msg === "audit").map((line) => line.subjectId);

  expect(subjects).toEqual([
    toPublicId("user", member.auth.userId),
    toPublicId("invite", invited.value.invite.id),
    toPublicId("workspace", owner.auth.workspaceId),
  ]);
});

// fails if: an Owner demoted after signing in still changes Governance with the role of their session
it("an Owner demoted since the session started is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const demoted = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const result = await setAgentCreation(deps, { ...demoted.auth, role: "owner" }, "owners");

  expect(result).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await getGovernance(deps, owner.auth)).toEqual({ ok: true, value: { agentCreation: "everyone" } });
});

// fails if: the migration gives the workspaces that existed Everyone instead of keeping Owners only
it("the migration keeps Owners only in the workspaces that existed before it", async () => {
  const deps = makeTestDeps();
  const existing = await ownerOfNewWorkspace(deps, ada);
  const migration = readFileSync(
    new URL("../../../migrations/0057_workspace_agent_creation.sql", import.meta.url),
    "utf8",
  );
  // One query, one transaction: the column comes back even when the migration fails.
  await deps.db.$client.query(
    `alter table "workspace" drop constraint "workspace_agent_creation_check";
     alter table "workspace" drop column "agent_creation";
     ${migration}`,
  );
  const created = await ownerOfNewWorkspace(deps, linus, "Globex");

  expect(await getGovernance(deps, existing.auth)).toEqual({ ok: true, value: { agentCreation: "owners" } });
  expect(await getGovernance(deps, created.auth)).toEqual({ ok: true, value: { agentCreation: "everyone" } });
});

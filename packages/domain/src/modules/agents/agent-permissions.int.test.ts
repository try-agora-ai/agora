import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { setAgentPermission } from "../identity/index.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { restoreAgent } from "./restore-agent.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@acme.test", name: "Linus" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

const fields = (name: string) => ({ name, description: "", instructions: "Be brief.", model: "test-small" });

/**
 * Ada is the Owner, with Governance on Owners only (#948); Grace and Linus are members an Owner allowed to create
 * agents; Bea is a member who was not allowed. Grace created Atlas.
 */
async function acme(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  await setCreationRule(deps, owner.auth, "agentCreation", "owners");
  const creator = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const otherAllowed = await personIn(deps, owner.auth.workspaceId, linus, "member");
  const notAllowed = await personIn(deps, owner.auth.workspaceId, bea, "member");
  for (const person of [creator, otherAllowed]) {
    await setAgentPermission(deps, owner.auth, { userId: person.auth.userId, allowed: true });
  }
  const atlas = await createAgent(deps, creator.auth, fields("Atlas"));
  if (!atlas.ok) throw new Error(atlas.error.code);
  return { owner, creator, otherAllowed, notAllowed, agentId: atlas.value.id };
}

const outcome = (result: { ok: true } | { ok: false; error: { code: string } }) =>
  result.ok ? "ok" : result.error.code;

// fails if: with Everyone a member needs an Owner's permission, or Owners only in one workspace reaches another (#948)
it("with Everyone any member creates agents; with Owners only a member not allowed is refused", async () => {
  const deps = makeTestDeps();
  const acmeOwner = await ownerOfNewWorkspace(deps, ada);
  const acmeMember = await personIn(deps, acmeOwner.auth.workspaceId, bea, "member");
  const globexOwner = await ownerOfNewWorkspace(deps, linus, "Globex");
  const globexMember = await personIn(deps, globexOwner.auth.workspaceId, grace, "member");

  const withEveryone = outcome(await createAgent(deps, acmeMember.auth, fields("Atlas")));
  await setCreationRule(deps, acmeOwner.auth, "agentCreation", "owners");
  const withOwnersOnly = {
    create: outcome(await createAgent(deps, acmeMember.auth, fields("Hermes"))),
    editOwn: outcome(
      await editAgent(deps, acmeMember.auth, (await agentNamed(deps, acmeOwner, "Atlas")) ?? "", fields("Atlas 2")),
    ),
    otherWorkspace: outcome(await createAgent(deps, globexMember.auth, fields("Hermes"))),
  };

  expect(withEveryone).toBe("ok");
  expect(withOwnersOnly).toEqual({ create: "forbidden", editOwn: "forbidden", otherWorkspace: "ok" });
});

async function agentNamed(deps: TestDeps, person: { auth: Parameters<typeof listAgents>[1] }, name: string) {
  const { agents } = await listAgents(deps, person.auth);
  return agents.find((agent) => agent.name === name)?.id;
}

// fails if: someone neither an Owner nor allowed creates an agent, or an allowed member cannot
it("an Owner and allowed members create agents; a member not allowed gets forbidden", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);

  const results = {
    owner: outcome(await createAgent(deps, people.owner.auth, fields("Owner's"))),
    creator: outcome(await createAgent(deps, people.creator.auth, fields("Creator's"))),
    otherAllowed: outcome(await createAgent(deps, people.otherAllowed.auth, fields("Other's"))),
    notAllowed: outcome(await createAgent(deps, people.notAllowed.auth, fields("Not allowed's"))),
  };

  expect(results).toEqual({ owner: "ok", creator: "ok", otherAllowed: "ok", notAllowed: "forbidden" });
  const { agents } = await listAgents(deps, people.owner.auth);
  expect(agents.map((agent) => agent.name)).toEqual(["Atlas", "Creator's", "Other's", "Owner's"]);
});

// fails if: an allowed member changes an agent they did not create, or the creator or an Owner cannot
it.each([
  {
    action: "edit",
    run: (deps: TestDeps, auth: Parameters<typeof editAgent>[1], id: string) =>
      editAgent(deps, auth, id, fields(`Edited ${id.slice(-6)}`)),
  },
  {
    action: "archive",
    run: (deps: TestDeps, auth: Parameters<typeof editAgent>[1], id: string) => archiveAgent(deps, auth, id),
  },
])(
  "$action: the creator and an Owner may; another allowed member and a member not allowed get forbidden",
  async ({ run }) => {
    const deps = makeTestDeps();
    const people = await acme(deps);

    const refused = {
      otherAllowed: outcome(await run(deps, people.otherAllowed.auth, people.agentId)),
      notAllowed: outcome(await run(deps, people.notAllowed.auth, people.agentId)),
    };
    const byCreator = outcome(await run(deps, people.creator.auth, people.agentId));
    const second = await createAgent(deps, people.creator.auth, fields("Scout"));
    if (!second.ok) throw new Error(second.error.code);
    const byOwner = outcome(await run(deps, people.owner.auth, second.value.id));

    expect({ ...refused, byCreator, byOwner }).toEqual({
      otherAllowed: "forbidden",
      notAllowed: "forbidden",
      byCreator: "ok",
      byOwner: "ok",
    });
  },
);

// fails if: restoring skips the permission the other changes have
it("restore: the creator and an Owner may; another allowed member and a member not allowed get forbidden", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);
  await archiveAgent(deps, people.creator.auth, people.agentId);

  const refused = {
    otherAllowed: outcome(await restoreAgent(deps, people.otherAllowed.auth, people.agentId, {})),
    notAllowed: outcome(await restoreAgent(deps, people.notAllowed.auth, people.agentId, {})),
  };
  const byCreator = outcome(await restoreAgent(deps, people.creator.auth, people.agentId, {}));
  await archiveAgent(deps, people.creator.auth, people.agentId);
  const byOwner = outcome(await restoreAgent(deps, people.owner.auth, people.agentId, {}));

  expect({ ...refused, byCreator, byOwner }).toEqual({
    otherAllowed: "forbidden",
    notAllowed: "forbidden",
    byCreator: "ok",
    byOwner: "ok",
  });
});

// fails if: a creator keeps changing their agent after an Owner stops allowing them, or the agent goes with it
it("a creator no longer allowed cannot edit or archive their agent, which stays as it was", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);
  await setAgentPermission(deps, people.owner.auth, { userId: people.creator.auth.userId, allowed: false });

  const edited = await editAgent(deps, people.creator.auth, people.agentId, fields("Atlas 2"));
  const archived = await archiveAgent(deps, people.creator.auth, people.agentId);

  expect([outcome(edited), outcome(archived)]).toEqual(["forbidden", "forbidden"]);
  const atlas = await getAgent(deps, people.owner.auth, people.agentId);
  expect(atlas.ok && { name: atlas.value.name, version: atlas.value.version, archived: atlas.value.archived }).toEqual({
    name: "Atlas",
    version: 1,
    archived: false,
  });
  const seenByCreator = await listAgents(deps, people.creator.auth);
  expect({ canCreate: seenByCreator.canCreate, canManage: seenByCreator.agents[0]?.canManage }).toEqual({
    canCreate: false,
    canManage: false,
  });
});

// fails if: the list says someone may change an agent the use cases would refuse, or the reverse
it("everyone in the workspace lists and opens the agents, each seeing what they may change", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);

  const seen = async (auth: Parameters<typeof listAgents>[1]) => {
    const list = await listAgents(deps, auth);
    const card = await getAgent(deps, auth, people.agentId);
    return { canCreate: list.canCreate, canManage: list.agents[0]?.canManage, opened: card.ok && card.value.name };
  };

  expect({
    owner: await seen(people.owner.auth),
    creator: await seen(people.creator.auth),
    otherAllowed: await seen(people.otherAllowed.auth),
    notAllowed: await seen(people.notAllowed.auth),
  }).toEqual({
    owner: { canCreate: true, canManage: true, opened: "Atlas" },
    creator: { canCreate: true, canManage: true, opened: "Atlas" },
    otherAllowed: { canCreate: true, canManage: false, opened: "Atlas" },
    notAllowed: { canCreate: false, canManage: false, opened: "Atlas" },
  });
});

// fails if: a refusal by canManageAgents leaves no trace in the log
it("a refused change is logged with the action and the agent, without its name", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);

  await editAgent(deps, people.notAllowed.auth, people.agentId, fields("Atlas 2"));

  const refusals = deps.logger.lines.filter((line) => line.msg === "agent change refused");
  expect(refusals.map((line) => ({ action: line.action, reason: line.reason, agentId: line.agentId }))).toEqual([
    { action: "edit", reason: "forbidden", agentId: `agent_${people.agentId}` },
  ]);
  expect(JSON.stringify(refusals)).not.toContain("Atlas");
});

// fails if: the edit decides on the authorization read before an Owner's change to it committed (ADR-0026)
it("an edit waiting while an Owner stops allowing the creator is refused", async () => {
  const deps = makeTestDeps();
  const people = await acme(deps);
  // A test connection plays the Owner's change in flight: the workspace row taken first, the flag turned off.
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("select id from workspace where id = $1 for no key update", [people.owner.auth.workspaceId]);
    await holder.query("update workspace_member set can_manage_agents = false where user_id = $1", [
      people.creator.auth.userId,
    ]);
    const edit = await startAndWait((await lockWaiters()) + 1, () =>
      editAgent(deps, people.creator.auth, people.agentId, fields("Atlas 2")),
    );
    await holder.query("commit");

    expect(outcome(await edit.pending)).toBe("forbidden");
  } finally {
    holder.release();
  }
  const atlas = await getAgent(deps, people.owner.auth, people.agentId);
  expect(atlas.ok && atlas.value.version).toBe(1);
});

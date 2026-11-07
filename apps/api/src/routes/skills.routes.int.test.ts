import {
  AgentResponse,
  AgentSkillChoiceListResponse,
  InviteSentResponse,
  MeResponse,
  Problem,
  SkillListResponse,
  SkillResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #644: an Owner manages the Skills of Library → Skills through the API, and the editor of an agent turns them on.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };

const research = {
  name: "Customer research",
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  toolIds: [],
};

// #766, ADR-0083: the public id of "Agora help", the same in every workspace.
const AGORA_HELP_ID = "skill_00000000-0000-4000-8000-00000000a901";
// #848: the other Skill of origin Agora, which Metis uses to propose.
const BUILD_ID = "skill_00000000-0000-4000-8000-00000000a902";

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  return session;
}

// fails if: the Skill is not created, edited into version 2, archived and restored through the API in the contract's
// format, or the list does not carry it
it("an Owner creates, edits, archives and restores a Skill", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const created = await expectJson(await send(app, owner, "POST", "/library/skills", research), 201, SkillResponse);
  const edited = await expectJson(
    await send(app, owner, "PUT", `/library/skills/${created.id}`, { ...research, instructions: "Use a table." }),
    200,
    SkillResponse,
  );
  const archived = await expectJson(
    await send(app, owner, "POST", `/library/skills/${created.id}/archive`),
    200,
    SkillResponse,
  );
  const blocked = await expectJson(
    await send(app, owner, "PUT", `/library/skills/${created.id}`, research),
    409,
    Problem,
  );
  const restored = await expectJson(
    await send(app, owner, "POST", `/library/skills/${created.id}/restore`),
    200,
    SkillResponse,
  );
  const listed = await expectJson(await app.request("/library/skills", { headers: owner }), 200, SkillListResponse);

  expect([created.version, edited.version, edited.instructions]).toEqual([1, 2, "Use a table."]);
  expect([archived.archived, blocked.code, restored.archived]).toEqual([true, "skill_archived", false]);
  // #766: "Agora help", of origin Agora, comes first in every workspace.
  expect(listed.skills.map((skill) => [skill.id, skill.origin])).toEqual([
    [AGORA_HELP_ID, "agora"],
    [BUILD_ID, "agora"],
    [created.id, "workspace"],
  ]);
});

// fails if: a Skill still takes Collections, or its answer still carries them (ADR-0082)
it("a Skill takes no Collections and its answer names none", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(
    await send(app, owner, "POST", "/library/skills", {
      ...research,
      collectionIds: ["collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1"],
    }),
    400,
    Problem,
  );
  const created = await send(app, owner, "POST", "/library/skills", research);

  expect(refused.code).toBe("validation_failed");
  expect(created.status).toBe(201);
  expect(await created.json()).not.toHaveProperty("collections");
});

// fails if: a member, or the Owner of another workspace, reads, edits or archives the Skill, or learns it exists
it("a member and another workspace's Owner get 404 for the Skill", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);
  // #996: a new workspace lets everyone create Skills; this is about who may not.
  await send(app, owner, "PUT", "/governance", {
    agentCreation: { rule: "everyone", groupIds: [] },
    skillCreation: { rule: "owners", groupIds: [] },
  });
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const created = await expectJson(await send(app, owner, "POST", "/library/skills", research), 201, SkillResponse);

  for (const session of [member, outsider]) {
    const statuses = [
      (await app.request(`/library/skills/${created.id}`, { headers: session })).status,
      (await send(app, session, "PUT", `/library/skills/${created.id}`, research)).status,
      (await send(app, session, "POST", `/library/skills/${created.id}/archive`)).status,
    ];
    expect(statuses).toEqual([404, 404, 404]);
  }
  expect((await send(app, member, "POST", "/library/skills", { ...research, name: "Other" })).status).toBe(404);
  expect((await app.request("/library/skills", { headers: member })).status).toBe(404);
  const theirs = await expectJson(await app.request("/library/skills", { headers: outsider }), 200, SkillListResponse);
  // #766: only the Skills of origin Agora, which every workspace has.
  expect(theirs.skills.map((skill) => skill.id)).toEqual([AGORA_HELP_ID, BUILD_ID]);
});

// fails if: the editor of an agent cannot list the Skills to pick, turn one on and off, or is given another
// workspace's
it("the editor of an agent lists the Skills, turns one on and off, and cannot pick another workspace's", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const skill = await expectJson(await send(app, owner, "POST", "/library/skills", research), 201, SkillResponse);
  const theirs = await expectJson(await send(app, outsider, "POST", "/library/skills", research), 201, SkillResponse);
  const atlas = { name: "Atlas", description: "", instructions: "Answer in one sentence.", model: "test-small" };

  const choices = await expectJson(
    await app.request("/agents/skills", { headers: owner }),
    200,
    AgentSkillChoiceListResponse,
  );
  const agent = await expectJson(
    await send(app, owner, "POST", "/agents", { ...atlas, skillIds: [skill.id] }),
    201,
    AgentResponse,
  );
  const off = await expectJson(
    await send(app, owner, "PUT", `/agents/${agent.id}`, { ...atlas, skillIds: [] }),
    200,
    AgentResponse,
  );
  const refused = await expectJson(
    await send(app, owner, "POST", "/agents", { ...atlas, name: "Scout", skillIds: [theirs.id] }),
    422,
    Problem,
  );

  expect(choices.skills).toEqual([{ id: skill.id, name: "Customer research", description: research.description }]);
  expect(agent.skills).toEqual([{ id: skill.id, name: "Customer research", archived: false }]);
  expect(off.skills).toEqual([]);
  expect(refused.detail).toBe("skillIds: Choose Skills of this workspace that are not archived.");
});

// fails if: "Agora help" may be edited, archived or restored, is not read with its origin, is offered to an agent, or
// an agent may be given it (#766, ADR-0083)
it("Agora help is read with its origin, never written, and no agent may have it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);
  // #996: a new workspace lets everyone create Skills; this is about who may not.
  await send(app, owner, "PUT", "/governance", {
    agentCreation: { rule: "everyone", groupIds: [] },
    skillCreation: { rule: "owners", groupIds: [] },
  });
  const atlas = { name: "Atlas", description: "", instructions: "Answer in one sentence.", model: "test-small" };

  const read = await expectJson(
    await app.request(`/library/skills/${AGORA_HELP_ID}`, { headers: owner }),
    200,
    SkillResponse,
  );
  const writes = await Promise.all([
    send(app, owner, "PUT", `/library/skills/${AGORA_HELP_ID}`, research),
    send(app, owner, "POST", `/library/skills/${AGORA_HELP_ID}/archive`),
    send(app, owner, "POST", `/library/skills/${AGORA_HELP_ID}/restore`),
    app.request(`/library/skills/${AGORA_HELP_ID}`, { headers: member }),
  ]);
  const choices = await expectJson(
    await app.request("/agents/skills", { headers: owner }),
    200,
    AgentSkillChoiceListResponse,
  );
  const refused = await expectJson(
    await send(app, owner, "POST", "/agents", { ...atlas, skillIds: [AGORA_HELP_ID] }),
    422,
    Problem,
  );

  expect(read).toMatchObject({ id: AGORA_HELP_ID, name: "Agora help", origin: "agora", archived: false, usedBy: [] });
  for (const answer of writes) await expectJson(answer, 404, Problem);
  expect(choices.skills).toEqual([]);
  expect(refused.detail).toBe("skillIds: Choose Skills of this workspace that are not archived.");
});

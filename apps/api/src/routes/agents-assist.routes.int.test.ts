import {
  AgentAssistResponse,
  CollectionResponse,
  fromPublicId,
  Problem,
  SkillResponse,
  ToolResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { adjustCredits, createMcpToolServer, setWorkspacePlan } from "@agora/domain";
import { joinWorkspace, makeTestDeps, signIn, startFakeLinearMcpServer } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #761, ADR-0083: `POST /agents/assist`, Metis in the agent's editor: its answer in the contract's shape, and who may
// not edit agents answered as for nothing there.

type App = ReturnType<typeof createApp>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const LINEAR_TOKEN = "lin_api_dedicated-account";

const postJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const draft = {
  name: "",
  description: "",
  instructions: "",
  model: "",
  toolIds: [],
  skillIds: [],
  collectionIds: [],
};
const asking = { draft, messages: [{ from: "person", text: "A pricing agent, please" }] };

async function ownerOf(app: App, deps: ReturnType<typeof makeTestDeps>) {
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(
    await postJson(app, session, "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );
  return { session, workspaceId: workspace.id };
}

/**
 * The workspace out of credits: on a plan of its own with no grant (`enterprise`), and the Trial's promotional credits
 * it was created with (#1352, ADR-0157) spent.
 */
async function outOfCredits(deps: ReturnType<typeof makeTestDeps>, workspaceId: string) {
  const scope = { workspaceId: workspaceId.slice("workspace_".length) };
  await setWorkspacePlan(deps, scope, { plan: "enterprise", actor: "operator:test" });
  const spent = await adjustCredits(deps, scope, {
    idempotencyKey: "trial-spent",
    amountMillicredits: -2_000_000,
    actor: "operator:test",
    reason: "the trial spent",
  });
  if (!spent.ok) throw new Error(spent.error.code);
}

// fails if: the draft's Tools, Skills and Collections do not reach Metis by their ids, or a suggestion does not come back
// in the contract's shape, its ids public
it("an Owner gets Metis's text and suggestions, the ids of the draft and of the suggestions public", async () => {
  const linear = await startFakeLinearMcpServer(LINEAR_TOKEN);
  try {
    const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
    const app = createApp(deps);
    const { session } = await ownerOf(app, deps);
    const product = await expectJson(
      await postJson(app, session, "/collections", { name: "Product docs", items: [] }),
      201,
      CollectionResponse,
    );
    const tool = await expectJson(
      await postJson(app, session, "/library/tools", {
        name: "Linear",
        serverUrl: linear.url,
        token: LINEAR_TOKEN,
        accountName: "bot",
        audience: null,
      }),
      201,
      ToolResponse,
    );
    const skill = await expectJson(
      await postJson(app, session, "/library/skills", {
        name: "Pricing playbook",
        description: "",
        whenToUse: "Use when asked about prices.",
        instructions: "Quote the price list.",
        toolIds: [],
      }),
      201,
      SkillResponse,
    );
    deps.metisModel.willReply(
      JSON.stringify({
        text: "Here is a start.",
        suggestions: [
          { field: "name", value: "Pricing" },
          { field: "toolIds", value: [tool.id] },
          { field: "skillIds", value: [skill.id] },
          { field: "collectionIds", value: [product.id] },
        ],
      }),
    );
    const chosen = { ...draft, toolIds: [tool.id], skillIds: [skill.id], collectionIds: [product.id] };

    const answer = await expectJson(
      await postJson(app, session, "/agents/assist", { ...asking, draft: chosen }),
      200,
      AgentAssistResponse,
    );

    expect(answer).toEqual({
      text: "Here is a start.",
      suggestions: [
        { field: "name", value: "Pricing" },
        { field: "toolIds", value: [tool.id] },
        { field: "skillIds", value: [skill.id] },
        { field: "collectionIds", value: [product.id] },
      ],
    });
    const draftMessage = deps.metisModel.calls[0]?.messages[0] ?? "";
    expect(draftMessage).toContain(
      `"toolIds":["${tool.id}"],"skillIds":["${skill.id}"],"collectionIds":["${product.id}"]`,
    );
  } finally {
    await linear.close();
  }
});

// fails if: a body past the limit is read whole instead of refused
it("a conversation past the size limit is refused as too large", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  const long = { from: "person", text: "a".repeat(20_000) };

  const refused = await expectJson(
    await postJson(app, session, "/agents/assist", { draft, messages: Array.from({ length: 400 }, () => long) }),
    413,
    Problem,
  );

  expect(refused).toMatchObject({
    code: "payload_too_large",
    title: "The conversation is too large",
    detail: "messages: Close the editor to start again.",
  });
  expect(deps.metisModel.calls).toEqual([]);
});

// fails if: the 11th ask of a minute reaches Metis, or is refused without when to ask again (review N1)
it("the 11th ask of a minute answers 429 with Retry-After", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  for (let ask = 0; ask < 10; ask++) {
    deps.metisModel.willReply('{"text": "Ok."}');
    expect((await postJson(app, session, "/agents/assist", asking)).status).toBe(200);
  }

  const refused = await postJson(app, session, "/agents/assist", asking);

  expect(await expectJson(refused.clone(), 429, Problem)).toMatchObject({
    code: "rate_limited",
    title: "Too many questions to Metis",
    detail: "Wait a minute before asking Metis again.",
  });
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(deps.metisModel.calls).toHaveLength(10);
});

// fails if: a conversation past 80,000 characters in all reaches Metis, or is refused without saying why (review N2)
it("a conversation past 80,000 characters in all is refused, saying to start again", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  const long = { from: "person", text: "a".repeat(20_000) };

  const refused = await expectJson(
    await postJson(app, session, "/agents/assist", { draft, messages: [long, long, long, long, long] }),
    400,
    Problem,
  );

  expect(refused.code).toBe("validation_failed");
  expect(refused.detail).toContain("The conversation passed 80,000 characters: close the editor to start again.");
  expect(deps.metisModel.calls).toEqual([]);
});

// fails if: a member who may not create agents learns Metis is there, or reaches the model
it("a member not allowed to create agents gets not found, and the model is not called", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: owner, workspaceId } = await ownerOf(app, deps);
  const member = await signIn(deps, "google", max);
  await joinWorkspace(deps, member, fromPublicId("workspace", workspaceId) ?? "", "member");
  // #948: "not allowed" needs Governance on Owners only; a new workspace lets everyone create agents.
  const ownersOnly = { ...Object.fromEntries(owner), "content-type": "application/json" };
  await app.request("/governance", {
    method: "PUT",
    headers: ownersOnly,
    body: JSON.stringify({
      agentCreation: { rule: "owners", groupIds: [] },
      skillCreation: { rule: "everyone", groupIds: [] },
    }),
  });

  const res = await postJson(app, member, "/agents/assist", asking);
  const refused = await expectJson(res, 404, Problem);
  // Only a refusal for asking too often says when to ask again.
  expect(res.headers.get("retry-after")).toBeNull();

  expect(refused).toMatchObject({ code: "not_found", title: "Not found" });
  expect(deps.metisModel.calls).toEqual([]);
});

// fails if: a model that fails is answered as anything but unavailable, with what the web shows to try again
it("a model that fails answers 503 unavailable, saying to try again", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  deps.metisModel.willFail(500, true);

  const res = await postJson(app, session, "/agents/assist", asking);
  const refused = await expectJson(res, 503, Problem);
  // Only a refusal for asking too often says when to ask again.
  expect(res.headers.get("retry-after")).toBeNull();

  expect(refused).toMatchObject({
    code: "agent_assist_unavailable",
    title: "Metis is unavailable",
    detail: "Metis could not answer now. Try again in a moment.",
  });
});

// fails if: a conversation that does not end with the person's question, or one without a session, reaches Metis
it("a conversation ending with Metis is invalid, and without a session there is no Metis", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);

  const invalid = await expectJson(
    await postJson(app, session, "/agents/assist", { draft, messages: [{ from: "metis", text: "Hi" }] }),
    400,
    Problem,
  );
  const anonymous = await app.request("/agents/assist", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(asking),
  });

  expect(invalid.code).toBe("validation_failed");
  expect(anonymous.status).toBe(401);
  expect(deps.metisModel.calls).toEqual([]);
});

// #764: fails if: the agent's and the Skill's editors each have a limit of their own, letting a person ask Metis more
// than 10 times a minute in all
it("the asks of the agent's and the Skill's editors count together: the 11th of a minute answers 429", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  const skillAsk = {
    draft: { name: "", description: "", whenToUse: "", instructions: "", toolIds: [] },
    messages: asking.messages,
  };
  for (let ask = 0; ask < 5; ask++) {
    deps.metisModel.willReply('{"text": "Ok."}').willReply('{"text": "Ok."}');
    expect((await postJson(app, session, "/agents/assist", asking)).status).toBe(200);
    expect((await postJson(app, session, "/library/skills/assist", skillAsk)).status).toBe(200);
  }

  const refused = await postJson(app, session, "/library/skills/assist", skillAsk);

  expect((await expectJson(refused.clone(), 429, Problem)).code).toBe("rate_limited");
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(deps.metisModel.calls).toHaveLength(10);
});

// fails if: a workspace out of credits with the billing switch on still has Metis answer, or is told something else
it("out of credits with the switch on, Metis is refused with out_of_credits and the model is not asked", async () => {
  const deps = makeTestDeps({ billing: { enforcement: "on", runReserveMillicredits: 5_000 } });
  const app = createApp(deps);
  const { session, workspaceId } = await ownerOf(app, deps);
  await outOfCredits(deps, workspaceId);

  const refused = await expectJson(await postJson(app, session, "/agents/assist", asking), 402, Problem);

  expect(refused.code).toBe("out_of_credits");
  expect(deps.agentAssistant.requests).toEqual([]);
});

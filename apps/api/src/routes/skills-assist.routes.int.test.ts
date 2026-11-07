import { fromPublicId, Problem, SkillAssistResponse, ToolResponse, WorkspaceResponse } from "@agora/contracts";
import { createMcpToolServer } from "@agora/domain";
import { joinWorkspace, makeTestDeps, signIn, startFakeLinearMcpServer } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #764, ADR-0083: `POST /library/skills/assist`, Metis in the Skill's editor: its answer in the contract's shape, with
// only the Tools of the person's workspace, and who may not manage Skills answered as for nothing there.

type App = ReturnType<typeof createApp>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
const LINEAR_TOKEN = "lin_api_dedicated-account";

const postJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const draft = { name: "", description: "", whenToUse: "", instructions: "", toolIds: [] };
const asking = { draft, messages: [{ from: "person", text: "A refunds skill, please" }] };

async function ownerOf(app: App, deps: ReturnType<typeof makeTestDeps>, account = ada, name = "Acme") {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await postJson(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: workspace.id };
}

// fails if: the draft's Tools do not reach Metis by their ids, a suggestion does not come back in the contract's shape
// with its ids public, or a Tool of another workspace is kept
it("an Owner gets Metis's text and suggestions, with only the Tools of their workspace, by public id", async () => {
  const linear = await startFakeLinearMcpServer(LINEAR_TOKEN);
  try {
    const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
    const app = createApp(deps);
    const toolOf = async (session: Headers, name: string) =>
      expectJson(
        await postJson(app, session, "/library/tools", {
          name,
          serverUrl: linear.url,
          token: LINEAR_TOKEN,
          accountName: "bot",
          audience: null,
        }),
        201,
        ToolResponse,
      );
    const { session } = await ownerOf(app, deps);
    const tool = await toolOf(session, "Linear");
    const other = await ownerOf(app, deps, tess, "Globex");
    const elsewhere = await toolOf(other.session, "Globex Linear");
    deps.metisModel.willReply(
      JSON.stringify({
        text: "Here is a start.",
        suggestions: [
          { field: "whenToUse", value: "When a customer asks for a refund." },
          { field: "toolIds", value: [tool.id, elsewhere.id] },
        ],
      }),
    );

    const answer = await expectJson(
      await postJson(app, session, "/library/skills/assist", { ...asking, draft: { ...draft, toolIds: [tool.id] } }),
      200,
      SkillAssistResponse,
    );

    expect(answer).toEqual({
      text: "Here is a start.",
      suggestions: [
        { field: "whenToUse", value: "When a customer asks for a refund." },
        { field: "toolIds", value: [tool.id] },
      ],
    });
    expect(deps.metisModel.calls[0]?.messages[0]).toContain(`"toolIds":["${tool.id}"]`);
  } finally {
    await linear.close();
  }
});

// fails if: a member learns Metis is there in the Skill's editor, is told when to ask again, or reaches the model
it("a member gets not found, and the model is not called", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { workspaceId, session } = await ownerOf(app, deps);
  // #996: a new workspace lets everyone create Skills; this is about who may not.
  await app.request("/governance", {
    method: "PUT",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({
      agentCreation: { rule: "everyone", groupIds: [] },
      skillCreation: { rule: "owners", groupIds: [] },
    }),
  });
  const member = await signIn(deps, "google", max);
  await joinWorkspace(deps, member, fromPublicId("workspace", workspaceId) ?? "", "member");

  const res = await postJson(app, member, "/library/skills/assist", asking);

  expect(await expectJson(res, 404, Problem)).toMatchObject({ code: "not_found", title: "Not found" });
  expect(res.headers.get("retry-after")).toBeNull();
  expect(deps.metisModel.calls).toEqual([]);
});

// fails if: a body past the limit is read whole, a model that fails is answered as anything but unavailable, a draft
// with a field a Skill does not have or a conversation ending with Metis reaches it, or there is Metis without a session
it("a body too large, a model that fails, an invalid ask and no session are each refused as such", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await ownerOf(app, deps);
  const long = { from: "person", text: "a".repeat(20_000) };
  deps.metisModel.willFail(500, true);

  const tooLarge = await postJson(app, session, "/library/skills/assist", {
    draft,
    messages: Array.from({ length: 400 }, () => long),
  });
  const failed = await postJson(app, session, "/library/skills/assist", asking);
  const collections = await postJson(app, session, "/library/skills/assist", {
    ...asking,
    draft: { ...draft, collectionIds: [] },
  });
  const endsWithMetis = await postJson(app, session, "/library/skills/assist", {
    draft,
    messages: [{ from: "metis", text: "Hi" }],
  });
  const anonymous = await app.request("/library/skills/assist", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(asking),
  });

  expect(await expectJson(tooLarge, 413, Problem)).toMatchObject({ code: "payload_too_large" });
  expect(await expectJson(failed, 503, Problem)).toMatchObject({
    code: "agent_assist_unavailable",
    detail: "Metis could not answer now. Try again in a moment.",
  });
  expect((await expectJson(collections, 400, Problem)).code).toBe("validation_failed");
  expect((await expectJson(endsWithMetis, 400, Problem)).code).toBe("validation_failed");
  expect(anonymous.status).toBe(401);
  expect(deps.metisModel.calls).toHaveLength(1);
});

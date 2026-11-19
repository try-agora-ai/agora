import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createConversation } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "../runs/index.ts";
import { ensureMetisRecord, findAgentRecord, findAgentVersionById } from "./agents.repo.ts";
import { ensureMetis } from "./metis.ts";
import { saveModelSettings } from "./model-settings.ts";

// fails if: automatic Metis creation keeps a model disabled while it waits for the workspace
it("Metis reads the model choice after a concurrent workspace change", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const [saving, creating] = await holdingWorkspace(auth.workspaceId, async () => {
    const { pending: saving } = await startAndWait(1, () =>
      saveModelSettings(deps, auth, {
        disabledProviders: [],
        disabledModels: ["test-small"],
        defaultModelId: null,
      }),
    );
    const { pending: creating } = await startAndWait(2, () => ensureMetis(deps, auth));
    return [saving, creating] as const;
  });
  expect((await saving).ok).toBe(true);
  const result = await creating;
  expect(result.ok && result.value.current.model).toBe("test-large");
});

// fails if: Metis ignores the workspace's default, uses a disabled model/provider, or leaks another workspace's choice
it.each([
  [[], [], "last", "last"],
  [[], ["first"], null, "second"],
  [["test"], [], null, "last"],
  [["test", "other"], [], null, null],
] as const)("Metis respects providers %j, models %j and default %s", async (providers, models, preferred, expected) => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "first", name: "First", provider: "test" },
        { id: "second", name: "Second", provider: "test" },
        { id: "last", name: "Last", provider: "other" },
      ]),
    ],
  });
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const saved = await saveModelSettings(deps, auth, {
    disabledProviders: [...providers],
    disabledModels: [...models],
    defaultModelId: preferred,
  });
  expect(saved.ok).toBe(true);
  const result = await ensureMetis(deps, auth);
  if (expected === null) expect(result).toEqual({ ok: false, error: { code: "agent_assist_unavailable" } });
  else expect(result.ok && result.value.current.model).toBe(expected);
  const elsewhere = await ensureMetis(deps, other);
  expect(elsewhere.ok && elsewhere.value.current.model).toBe("first");
});

// fails if: a code deployment cannot upgrade an existing Metis's instructions without changing its identity
it.each(["instructions", "name", "description"] as const)(
  "existing workspaces adopt the current Metis %s in one new version under concurrent requests",
  async (field) => {
    const deps = makeTestDeps();
    const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
    const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
    const code = await ensureMetis(deps, other);
    if (!code.ok) throw new Error(code.error.code);
    const now = deps.clock.now();
    const legacy = await deps.db.transaction((tx) =>
      ensureMetisRecord(tx, auth, {
        agentId: randomUUID(),
        versionId: randomUUID(),
        now,
        fields: {
          ...ATLAS,
          name: code.value.current.name,
          description: code.value.current.description,
          instructions: code.value.current.instructions,
          [field]: "Legacy Metis configuration",
        },
      }),
    );
    const conversations = await Promise.all([createConversation(deps, auth, {}), createConversation(deps, auth, {})]);
    await Promise.all(
      conversations.map((conversation) => {
        if (!conversation.ok) throw new Error(conversation.error.code);
        return postMessageAndRequestRuns(deps, auth, {
          roomId: conversation.value.id,
          eventId: randomUUID(),
          text: "Hi",
        });
      }),
    );
    const current = await findAgentRecord(deps.db, auth, legacy.id);
    expect(current).toMatchObject({
      name: "Metis",
      current: { number: 2, name: "Metis", description: "Your personal assistant in Agora." },
    });
    expect((await findAgentRecord(deps.db, other, code.value.id))?.current.number).toBe(1);
    expect(await findAgentRecord(deps.db, other, legacy.id)).toBeUndefined();
    expect(current?.current.instructions).toContain("You are Metis, Agora's personal assistant.");
    expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([legacy.id, legacy.id]);
    expect((await findAgentVersionById(deps.db, auth, legacy.current.id))?.[field]).toBe("Legacy Metis configuration");
  },
);

// fails if: the default a workspace has without a choice (#1155) moves Metis to GPT-6 Luna; changing Metis's model is
// out of #1155's scope, and Metis keeps the Owner's default, or else the first model on
it("Metis keeps the first model on when the Owner chose no default, whatever the workspace's default", async () => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "gpt-5", name: "GPT-5", provider: "openai" },
        { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
      ]),
    ],
  });
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });

  const result = await ensureMetis(deps, auth);

  expect(result.ok && result.value.current.model).toBe("gpt-5");
});

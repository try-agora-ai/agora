import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { findAgentVersion, insertAgent } from "./agents.repo.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { restoreAgent } from "./restore-agent.ts";

// #1302: each agent version has a reasoning level, `low` unless whoever configures the agent chose another.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const atlas = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "gpt-6-luna" };

async function setUp() {
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
  });
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  return { deps, owner, outsider };
}

// fails if: an agent created without a choice does not reason at `low`, or the choice is not kept on its version
it.each([
  [undefined, "low"],
  ["off", "off"],
  ["high", "high"],
] as const)("an agent created with level %s runs at %s", async (chosen, level) => {
  const { deps, owner } = await setUp();

  const created = await createAgent(deps, owner.auth, {
    ...atlas,
    ...(chosen !== undefined && { reasoningLevel: chosen }),
  });

  if (!created.ok) throw new Error(created.error.code);
  expect(created.value.reasoningLevel).toBe(level);
  const version = await findAgentVersion(deps.db, owner.auth, created.value.id, 1);
  expect(version?.reasoningLevel).toBe(level);
});

// fails if: an agent written before #1302, with no level of its own, does not run at `low`
it("an agent written without a level reasons at low", async () => {
  const { deps, owner } = await setUp();
  const agentId = crypto.randomUUID();
  await deps.db.transaction((tx) =>
    insertAgent(tx, owner.auth, { agentId, versionId: crypto.randomUUID(), fields: atlas, now: deps.clock.now() }),
  );

  const shown = await getAgent(deps, owner.auth, agentId);

  expect(shown.ok && shown.value.reasoningLevel).toBe("low");
});

// fails if: changing only the level is not a change, or an edit that leaves the level out resets it to the default
it("changing only the level writes a version; an edit without it keeps the agent's", async () => {
  const { deps, owner } = await setUp();
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);

  const raised = await editAgent(deps, owner.auth, created.value.id, { ...atlas, reasoningLevel: "medium" });
  const kept = await editAgent(deps, owner.auth, created.value.id, { ...atlas, instructions: "Be very brief." });

  expect(raised.ok && [raised.value.version, raised.value.reasoningLevel]).toEqual([2, "medium"]);
  expect(kept.ok && [kept.value.version, kept.value.reasoningLevel]).toEqual([3, "medium"]);
  const unchanged = await editAgent(deps, owner.auth, created.value.id, {
    ...atlas,
    instructions: "Be very brief.",
    reasoningLevel: "medium",
  });
  expect(unchanged.ok && unchanged.value.version).toBe(3);
});

// fails if: restoring an agent under another name writes its new version at the default level
it("an agent restored under another name keeps its level", async () => {
  const { deps, owner } = await setUp();
  const created = await createAgent(deps, owner.auth, { ...atlas, reasoningLevel: "high" });
  if (!created.ok) throw new Error(created.error.code);
  const archived = await archiveAgent(deps, owner.auth, created.value.id);
  if (!archived.ok) throw new Error(archived.error.code);

  const restored = await restoreAgent(deps, owner.auth, created.value.id, { name: "Atlas Two" });

  expect(restored.ok && [restored.value.version, restored.value.reasoningLevel]).toEqual([2, "high"]);
});

// fails if: a person of another workspace can change, or read, the level of an agent that is not theirs
it("a person of another workspace cannot change an agent's level", async () => {
  const { deps, owner, outsider } = await setUp();
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);

  const edited = await editAgent(deps, outsider.auth, created.value.id, { ...atlas, reasoningLevel: "high" });

  expect(edited).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(await findAgentVersion(deps.db, outsider.auth, created.value.id, 1)).toBeUndefined();
  const shown = await getAgent(deps, owner.auth, created.value.id);
  expect(shown.ok && [shown.value.version, shown.value.reasoningLevel]).toEqual([1, "low"]);
});

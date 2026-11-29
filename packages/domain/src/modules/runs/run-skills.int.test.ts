import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom, giveSkillOldCollections } from "../../testing/library.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { linearTool, toolServerFor } from "../../testing/tools.ts";
import { editAgent } from "../agents/index.ts";
import { archiveSkill, createCollection, createSkill, editSkill } from "../library/index.ts";
import { postMessage } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #644 (D2 of epic #643): a run of an agent with Skills gets their instructions after the agent's, each with its name
// and "when to use"; their Tools add to the agent's only where the Room allows them (ADR-0064), and they name no
// Collection (ADR-0082).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const research: Parameters<typeof createSkill>[2] = {
  name: "Customer research",
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  toolIds: [],
};

const generate = (deps: TestDeps, agentRuntime: FakeAgentRuntime, auth: AuthContext, runId: string) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** Ada's Room with Atlas given the Skill `setUp` creates, and a run queued for her request. */
async function runWithSkill(deps: TestDeps, setUp: (owner: AuthContext, roomId: string) => Promise<string>) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what did customers say?");
  const skillId = await setUp(owner, roomId);
  const edited = await editAgent(deps, owner, agentId, { ...ATLAS, skillIds: [skillId] });
  if (!edited.ok) throw new Error(edited.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, runId: run.runId, skillId };
}

async function skillOf(deps: TestDeps, owner: AuthContext, fields: Partial<typeof research> = {}) {
  const created = await createSkill(deps, owner, { ...research, ...fields });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

// fails if: a run of an agent without Skills fails, or tells the model it has some
it("a run of an agent without Skills has no section of Skills", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what did customers say?");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const runtime = new FakeAgentRuntime().willReply("Exports.");

  await generate(deps, runtime, owner, run.runId);

  const prompt = String(runtime.calls[0]?.systemPrompt);
  expect(prompt).toContain("Answer in one sentence.");
  expect(prompt).not.toContain("Skills you have");
});

// fails if: the Skill's instructions do not reach the model, come before the agent's, lose the name or "when to use",
// or the run does not log how many Skills it used, or logs their text
it("a run gets the instructions of its agent's Skill after the agent's, and logs how many Skills it used", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await runWithSkill(deps, (auth) => skillOf(deps, auth));
  const runtime = new FakeAgentRuntime().willReply("They asked for exports.");

  await generate(deps, runtime, owner, runId);

  const prompt = String(runtime.calls[0]?.systemPrompt);
  expect(prompt).toContain(
    [
      "Answer in one sentence.",
      "",
      'Skills you have. Follow a Skill\'s instructions when its "When to use" applies:',
      "",
      '<skill name="Customer research">',
      "When to use: Use when the person asks about customer interviews.",
      "Quote the customer, then name the pattern.",
      "</skill>",
    ].join("\n"),
  );
  const lines = deps.logger.lines.filter((line) => line.msg === "run skills used");
  expect(lines.map((line) => line.skills)).toEqual([1]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Quote the customer");
});

// fails if: an edit of the Skill does not reach the next run, or an archived Skill stops working for the agent
it("a run reads the Skill as it is now, archived or not", async () => {
  const deps = makeTestDeps();
  const { owner, runId, skillId } = await runWithSkill(deps, (auth) => skillOf(deps, auth));
  const edited = await editSkill(deps, owner, skillId, { ...research, instructions: "Answer with a table." });
  if (!edited.ok) throw new Error(edited.error.code);
  await archiveSkill(deps, owner, skillId);
  const runtime = new FakeAgentRuntime().willReply("A table.");

  await generate(deps, runtime, owner, runId);

  const prompt = String(runtime.calls[0]?.systemPrompt);
  expect(prompt).toContain("Answer with a table.");
  expect(prompt).not.toContain("Quote the customer");
});

// fails if: a Collection a Skill had before ADR-0082 is named to the model, even one the Room uses
it("a run names no Collection of a Skill, even one it had and the Room uses", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await runWithSkill(deps, async (auth, roomId) => {
    const { collectionId } = await collectionInRoom(deps, auth, roomId, {
      name: "Interviews",
      source: { name: "Acme Notion", kind: "notion" },
      documents: [{ documentId: "page-1", title: "Interview 1", text: "We need exports." }],
    });
    const skillId = await skillOf(deps, auth, {});
    await giveSkillOldCollections(deps, auth, skillId, [collectionId]);
    return skillId;
  });
  const runtime = new FakeAgentRuntime().willReply("Exports.");

  await generate(deps, runtime, owner, runId);

  const prompt = String(runtime.calls[0]?.systemPrompt);
  expect(prompt).toContain("Quote the customer, then name the pattern.");
  expect(prompt).not.toContain("Search these Collections");
});

// fails if: a Tool of the Skill whose audience is a Collection the Room does not use is offered, or one for the whole
// workspace is not
it("a Tool of the Skill is offered only where the Room allows it", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const server = linear;
  const deps = makeTestDeps({ toolServer: toolServerFor(server) });
  const { owner, runId } = await runWithSkill(deps, async (auth) => {
    const dataSourceId = deps.libraryIndex.addDataSource(auth.workspaceId, { name: "Wiki", kind: "notion" });
    const product = await createCollection(deps, auth, { name: "Product", items: [{ dataSourceId }] });
    if (!product.ok) throw new Error(product.error.code);
    const forProduct = await linearTool(deps, auth, server, { token: TOKEN, audienceCollectionId: product.value.id });
    const forWorkspace = await linearTool(deps, auth, server, { token: TOKEN, name: "Tracker" });
    return skillOf(deps, auth, { toolIds: [forProduct, forWorkspace] });
  });
  const runtime = new FakeAgentRuntime().willReply("Open.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([
    ["tracker_acme__create_issue", "tracker_acme__get_issue", "tracker_acme__list_issues", "wait_for_run"],
  ]);
});

// fails if: a long fixed band is truncated or rejected, consumes no total budget, or loses the triggering request
it("keeps long Skills whole and sends the request even when A alone exceeds the total budget", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "older conversation");
  const skillIds = [];
  for (const name of ["First", "Second"]) {
    skillIds.push(await skillOf(deps, scene.owner, { name, instructions: `${name} ${"x".repeat(19_900)}` }));
  }
  const edited = await editAgent(deps, scene.owner, scene.agentId, { ...ATLAS, skillIds });
  if (!edited.ok) throw new Error(edited.error.code);
  const posted = await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: "@Atlas answer this request",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: posted.value.event.seq,
    agentIds: [scene.agentId],
  });
  const runtime = new FakeAgentRuntime().willReply("Ok.");
  const result = await generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
    runId: run?.runId ?? "",
    contextTokens: 10_000,
    mostContextTokens: 9000,
    runWait: { pollMs: 2000, maxMs: 600000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1800000, maxCostMicroUsd: 5000000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  expect(result.ok && result.value.kind).toBe("finished");
  expect(runtime.calls[0]?.systemPrompt).toContain(`First ${"x".repeat(19_900)}`);
  expect(runtime.calls[0]?.systemPrompt).toContain(`Second ${"x".repeat(19_900)}`);
  expect(runtime.calls[0]?.messages).toEqual(["[Thu 2026-01-01 00:00] [Ada]: @Atlas answer this request"]);
  expect(runtime.calls[0]).toMatchObject({ contextCut: true, contextBandTokens: { fixed: expect.any(Number) } });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("xxxxx");
});

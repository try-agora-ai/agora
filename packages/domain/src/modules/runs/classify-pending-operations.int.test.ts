import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeToolOperationJudge } from "../../testing/fakes/tool-operation-judge.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { linearTool, toolServerFor } from "../../testing/tools.ts";
import { setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
import { classifyToolOperations, createTool, getTool, replaceToolToken } from "../library/index.ts";
import { classifyPendingOperations } from "./classify-pending-operations.ts";

// ADR-0168: the operations of a Tool, classified when the list is read by the server's annotations and the verb of the
// name, and by the cheap judge, on the Run Worker's sweep, when neither decides.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";

/** A clock the test moves forward by hand. */
function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/** The Linear Tool of a new workspace of `account`, with the operations the fake server offers now. */
async function linearWithAmbiguous(deps: ReturnType<typeof makeTestDeps>, server: FakeLinearMcpServer, account = ada) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, account);
  const toolId = await linearTool(deps, owner, server, { token: TOKEN });
  return { owner, toolId };
}

async function classes(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, toolId: string) {
  const view = await getTool(deps, owner, { toolId });
  if (!view.ok) throw new Error(view.error.code);
  return Object.fromEntries(view.value.operations.map((each) => [each.name, [each.access, each.classifiedBy]]));
}

// fails if: an operation is not classified by its annotation or verb when listed, an ambiguous one is not sensitive
// until judged, the judge's answer is not written, or a second workspace asks the judge again for the same operation
it("rules classify on listing, the judge classifies the rest once, and its answer is cached for every workspace", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  linear.addOperation("issue_comments", false);
  const judge = new FakeToolOperationJudge().willClassify("write");
  const deps = makeTestDeps({ toolServer: toolServerFor(linear), operationJudge: judge });
  const acme = await linearWithAmbiguous(deps, linear);

  expect(await classes(deps, acme.owner, acme.toolId)).toEqual({
    create_issue: ["write", "verb"],
    get_issue: ["read", "annotation"],
    issue_comments: ["sensitive", "judge_pending"],
    list_issues: ["read", "annotation"],
  });

  expect(await classifyPendingOperations({ ...deps, operationJudge: judge })).toEqual({
    judged: 1,
    cached: 0,
    after: undefined,
  });
  expect((await classes(deps, acme.owner, acme.toolId)).issue_comments).toEqual(["write", "judge"]);
  expect(judge.calls).toEqual([{ name: "issue_comments", description: "issue_comments (added)" }]);

  const globex = await linearWithAmbiguous(deps, linear, bob);
  expect(await classifyPendingOperations({ ...deps, operationJudge: judge })).toEqual({
    judged: 0,
    cached: 1,
    after: undefined,
  });
  expect((await classes(deps, globex.owner, globex.toolId)).issue_comments).toEqual(["write", "judge"]);
  expect(judge.calls).toHaveLength(1);
});

// fails if: a failed judgement unblocks the operation, or the judge overwrites the class an Owner corrected
it("a failed judgement leaves the operation sensitive, and the judge never overwrites an Owner's correction", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  linear.addOperation("issue_comments", false);
  const judge = new FakeToolOperationJudge().willFail();
  const deps = makeTestDeps({ toolServer: toolServerFor(linear), operationJudge: judge });
  const { owner, toolId } = await linearWithAmbiguous(deps, linear);

  expect(await classifyPendingOperations({ ...deps, operationJudge: judge })).toEqual({
    judged: 0,
    cached: 0,
    after: undefined,
  });
  expect((await classes(deps, owner, toolId)).issue_comments).toEqual(["sensitive", "judge_pending"]);

  const corrected = await classifyToolOperations(deps, owner, {
    toolId,
    operations: [{ name: "issue_comments", access: "write" }],
  });
  expect(corrected.ok).toBe(true);
  expect(await classifyPendingOperations({ ...deps, operationJudge: judge })).toEqual({
    judged: 0,
    cached: 0,
    after: undefined,
  });
  expect((await classes(deps, owner, toolId)).issue_comments).toEqual(["write", "owner"]);
});

// fails if: the judge's call is not a usage event of the operation's workspace (ADR-0154), another workspace sees it, a
// workspace out of credits with the switch on still pays the judge, or one workspace has more than five judged a pass,
// while the cache, which costs nothing, still classifies its operations
it("each judgement is a usage event of its workspace, capped per pass, and none without credits", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  for (let n = 1; n <= 6; n++) linear.addOperation(`thing_${n}`, false);
  const judge = new FakeToolOperationJudge();
  for (let n = 1; n <= 5; n++) judge.willClassify("write");
  // The sweep reads the oldest first: Acme's operations, then Globex's, an hour later.
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ toolServer: toolServerFor(linear), operationJudge: judge, clock });
  const acme = await linearWithAmbiguous(deps, linear);
  clock.advance(3_600_000);
  const broke = makeTestDeps({
    toolServer: toolServerFor(linear),
    operationJudge: judge,
    clock,
    billing: { enforcement: "on", runReserveMillicredits: 5_000 },
  });
  const globex = await linearWithAmbiguous(broke, linear, bob);
  await setWorkspacePlan(broke, globex.owner, { plan: "enterprise", actor: "operator:test" });

  // The cache is free: what Acme's judgements answered classifies Globex's same operations too.
  expect(await classifyPendingOperations({ ...broke, operationJudge: judge })).toEqual({
    judged: 5,
    cached: 5,
    after: undefined,
  });

  expect(judge.calls).toHaveLength(5);
  expect(await usageCostBySource(deps, acme.owner, { since: new Date(0) })).toEqual([
    { source: "tool_judge", events: 5, costMicroUsd: 200, millicredits: 60 },
  ]);
  expect(await usageCostBySource(deps, globex.owner, { since: new Date(0) })).toEqual([]);
  const pendingAtGlobex = Object.values(await classes(deps, globex.owner, globex.toolId)).filter(
    ([, source]) => source === "judge_pending",
  );
  // Six operations no verb decides: five classified from the cache, one left for when Globex has credits.
  expect(pendingAtGlobex).toHaveLength(1);
});

// fails if: the credits checked once for a pass let the judge go on paying after the workspace ran out of them
it("a workspace that runs out of credits during a pass is not judged again in it", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  for (let n = 1; n <= 3; n++) linear.addOperation(`thing_${n}`, false);
  const broke = makeTestDeps({
    toolServer: toolServerFor(linear),
    billing: { enforcement: "on", runReserveMillicredits: 5_000 },
  });
  const { owner } = await linearWithAmbiguous(broke, linear);
  // The first judgement leaves the workspace without credits: it moves to a plan with none.
  const judge = new FakeToolOperationJudge().willClassify("write", async () => {
    await setWorkspacePlan(broke, owner, { plan: "enterprise", actor: "operator:test" });
  });

  expect(await classifyPendingOperations({ ...broke, operationJudge: judge })).toEqual({
    judged: 1,
    cached: 0,
    after: undefined,
  });
  expect(judge.calls).toHaveLength(1);
});

// fails if: the judge's answer for one revision of an operation is written on the revision that replaced it meanwhile,
// or the call it made is not billed
it("a judgement of a revision replaced while the judge thought is not written, and the new one stays pending", async () => {
  const server = new FakeToolServer();
  const url = "https://mcp.tracker.test/mcp";
  const thing = { name: "issue_things", description: "Things", inputSchema: { type: "object" }, readOnlyHint: false };
  server.serve(url, "tracker-token", [thing]);
  const deps = makeTestDeps({ toolServer: server });
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const created = await createTool(deps, owner, {
    name: "Tracker",
    serverUrl: url,
    token: "tracker-token",
    accountName: "bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const toolId = created.value.id;
  const judge = new FakeToolOperationJudge().willClassify("write", async () => {
    server.serve(url, "tracker-token", [{ ...thing, description: "Things, and deletes them" }]);
    const replaced = await replaceToolToken(deps, owner, { toolId, token: "tracker-token" });
    if (!replaced.ok) throw new Error(replaced.error.code);
  });

  expect(await classifyPendingOperations({ ...deps, operationJudge: judge })).toEqual({
    judged: 0,
    cached: 0,
    after: undefined,
  });
  expect((await classes(deps, owner, toolId)).issue_things).toEqual(["sensitive", "judge_pending"]);
  // The call was made and paid for, though its answer is not kept: it is billed once, as its own event.
  expect(await usageCostBySource(deps, owner, { since: new Date(0) })).toEqual([
    { source: "tool_judge", events: 1, costMicroUsd: 40, millicredits: 12 },
  ]);
});

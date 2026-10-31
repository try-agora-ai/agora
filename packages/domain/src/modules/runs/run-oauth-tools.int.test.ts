import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, oauthLinearTool, toolServerFor } from "../../testing/tools.ts";
import { completeToolOAuth, getTool, markToolNeedsReconnecting, startToolReconnection } from "../library/index.ts";
import { postMessage } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #642 (ADR-0077): a run reads with the token of a Tool connected by OAuth, as the vault holds it (renewed or not), and
// a refused account leaves the Tool to an Owner's reconnection on the same Tool. The fake Linear is on the network,
// through the real MCP client; the vault is faked in memory.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const FIRST_TOKEN = "oauth-access-token-1";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const LISTED = '<tool_result source="tool" tool="Linear" operation="list_issues" audience="Workspace">\n';
const REFUSED = "The Tool's account needs reconnecting by an Owner of the workspace: nothing was done.";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/** Ada's Room with Atlas given Linear, connected by OAuth with list_issues "Read". */
async function oauthLinearInRoom() {
  linear = await startFakeLinearMcpServer(FIRST_TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const toolId = await oauthLinearTool(deps, owner, linear, { token: FIRST_TOKEN, read: ["list_issues"] });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  return { deps, linear, owner, roomId, agentId, toolId };
}

/** One run of Atlas for a new message of the Room, which calls list_issues once and replies with what it read. */
async function runReading(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "And now?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const agentRuntime = new FakeAgentRuntime().willCallTool("linear__list_issues", {}, (output) => output);
  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  return reply.ok && reply.value.kind === "finished" ? reply.value.text : undefined;
}

/** The Owner reconnects the Tool by OAuth, and the authorization server now grants `token`. */
async function reconnect(deps: TestDeps, owner: AuthContext, toolId: string, token: string) {
  const started = await startToolReconnection(deps, owner, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  return completeToolOAuth(deps, owner, deps.connectionCredentials.approveMcp(started.value.authorizationUrl, token));
}

const needsReconnecting = async (deps: TestDeps, owner: AuthContext, toolId: string) => {
  const tool = await getTool(deps, owner, { toolId });
  return tool.ok && tool.value.needsReconnecting;
};

// fails if: the run reads with a token other than the one the vault holds now, after the vault renewed it
it("a run reads with the token the vault renewed when the old one ended", async () => {
  const { deps, linear, owner, roomId, agentId } = await oauthLinearInRoom();
  const [credential] = deps.connectionCredentials.credentials;
  if (!credential) throw new Error("no credential");
  deps.connectionCredentials.renewToolToken(credential.id, "oauth-access-token-renewed");
  linear.acceptToken("oauth-access-token-renewed");

  const read = await runReading(deps, owner, roomId, agentId);

  expect(read?.startsWith(LISTED)).toBe(true);
  expect(linear.calls).toEqual([{ operation: "list_issues", args: {} }]);
});

// fails if: a refusal does not mark the Tool, or the reconnection does not give the same Tool a token that works
it("a token the server refuses marks the Tool to reconnect, and the reconnection on the same Tool reads again", async () => {
  const { deps, linear, owner, roomId, agentId, toolId } = await oauthLinearInRoom();
  linear.acceptToken("oauth-access-token-2");

  const refused = await runReading(deps, owner, roomId, agentId);
  const markedBefore = await needsReconnecting(deps, owner, toolId);
  const reconnected = await reconnect(deps, owner, toolId, "oauth-access-token-2");
  const read = await runReading(deps, owner, roomId, agentId);

  expect(refused).toBe(REFUSED);
  expect(markedBefore).toBe(true);
  expect(reconnected).toEqual({ ok: true, value: { toolId, reconnected: true } });
  expect(await needsReconnecting(deps, owner, toolId)).toBe(false);
  expect(read?.startsWith(LISTED)).toBe(true);
  // The old credential was retired: one in use for the Tool's Connection.
  expect(deps.connectionCredentials.credentials.length).toBe(1);
});

// fails if: an `invalid_grant` at the vault's renewal leaves the Tool offered as if its account worked
it("the vault's renewal refused (invalid_grant) marks the Tool to reconnect", async () => {
  const { deps, owner, roomId, agentId, toolId } = await oauthLinearInRoom();
  const [credential] = deps.connectionCredentials.credentials;
  if (!credential) throw new Error("no credential");
  await deps.connectionCredentials.invalidate({
    workspaceId: owner.workspaceId,
    credentialId: credential.id,
    grant: credential.grant,
  });

  const refused = await runReading(deps, owner, roomId, agentId);

  expect(refused).toBe(REFUSED);
  expect(await needsReconnecting(deps, owner, toolId)).toBe(true);
});

// fails if: the old credential's refusal, heard after the reconnection, marks the new credential, whose grant is 1 too
it("a refusal of the old credential's token, heard after the reconnection, marks nothing", async () => {
  const { deps, owner, toolId } = await oauthLinearInRoom();
  const [old] = deps.connectionCredentials.credentials;
  if (!old) throw new Error("no credential");
  const reconnected = await reconnect(deps, owner, toolId, FIRST_TOKEN);
  if (!reconnected.ok) throw new Error(reconnected.error.code);

  await markToolNeedsReconnecting(
    deps,
    owner,
    { id: toolId, connectionId: old.connectionId, credentialId: old.id },
    old.grant,
  );

  expect(await needsReconnecting(deps, owner, toolId)).toBe(false);
});

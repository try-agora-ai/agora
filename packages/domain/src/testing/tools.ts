import { createMcpToolServer } from "../adapters/mcp/mcp-tool-server.ts";
import { editAgent } from "../modules/agents/edit-agent.ts";
import { getAgent } from "../modules/agents/get-agent.ts";
import { setAgentToolAccess } from "../modules/library/agent-tool-access.ts";
import { classifyToolOperations } from "../modules/library/classify-tool-operations.ts";
import { completeToolOAuth } from "../modules/library/complete-tool-oauth.ts";
import { createTool } from "../modules/library/create-tool.ts";
import { markToolNeedsReconnecting } from "../modules/library/room-tools.ts";
import { startToolOAuth } from "../modules/library/start-tool-oauth.ts";
import { findToolRecord } from "../modules/library/tools.repo.ts";
import { beginGeneration } from "../modules/runs/begin-generation.ts";
import { changeRunState } from "../modules/runs/change-run-state.ts";
import { queueRuns } from "../modules/runs/queue-runs.ts";
import { requestApproval } from "../modules/runs/request-approval.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { ToolServer } from "../ports/tool-server.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeLinearMcpServer } from "./fake-linear-mcp-server.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** #384: the real client of the Tools, allowed to reach the fake Linears on this machine over plain HTTP. */
export const toolServerFor = (...linears: FakeLinearMcpServer[]): ToolServer =>
  createMcpToolServer({ allowedHosts: linears.map((linear) => linear.host) });

/**
 * #384: a Tool of `owner`'s workspace bound to the fake Linear with `token`, its audience the workspace or the
 * Collection `audienceCollectionId`, and the operations in `read` marked "Read" by the Owner; the rest stay "Needs
 * approval". `deps.toolServer` must reach the fake (`toolServerFor`).
 */
export async function linearTool(
  deps: TestDeps,
  owner: AuthContext,
  linear: FakeLinearMcpServer,
  input: {
    token: string;
    name?: string;
    accountName?: string;
    audienceCollectionId?: string | null;
    read?: string[];
  },
): Promise<string> {
  const created = await createTool(deps, owner, {
    name: input.name ?? "Linear",
    serverUrl: linear.url,
    token: input.token,
    accountName: input.accountName ?? "agora-bot@acme.test",
    audienceCollectionId: input.audienceCollectionId ?? null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const read = input.read ?? [];
  if (read.length > 0) {
    const operations = read.map((name) => ({ name, access: "read" as const }));
    const classified = await classifyToolOperations(deps, owner, { toolId: created.value.id, operations });
    if (!classified.ok) throw new Error(classified.error.code);
  }
  return created.value.id;
}

/**
 * #642: a Tool of `owner`'s workspace for the whole workspace, connected to the fake Linear by OAuth: the Owner starts,
 * authorizes at the server's authorization server, which grants `token`, and comes back. The operations in `read` are
 * marked "Read" by the Owner. `deps.toolServer` must reach the fake (`toolServerFor`).
 */
export async function oauthLinearTool(
  deps: TestDeps,
  owner: AuthContext,
  linear: FakeLinearMcpServer,
  input: { token: string; read?: string[] },
): Promise<string> {
  const started = await startToolOAuth(deps, owner, {
    name: "Linear",
    serverUrl: linear.url,
    audienceCollectionId: null,
  });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, input.token);
  const completed = await completeToolOAuth(deps, owner, back);
  if (!completed.ok) throw new Error(completed.error.code);
  const read = input.read ?? [];
  if (read.length > 0) {
    const operations = read.map((name) => ({ name, access: "read" as const }));
    const classified = await classifyToolOperations(deps, owner, { toolId: completed.value.toolId, operations });
    if (!classified.ok) throw new Error(classified.error.code);
  }
  return completed.value.toolId;
}

/**
 * #384: the agent `agentId`, as it is, given `toolIds` in a new version, at "Ask for approval" on each (ADR-0168): every
 * write asks the Room, as a Tool chosen by a version did before ADR-0168, which the tests of approvals exercise.
 */
export async function giveAtlasTools(deps: TestDeps, owner: AuthContext, agentId: string, toolIds: string[]) {
  const agent = await getAgent(deps, owner, agentId);
  if (!agent.ok) throw new Error(agent.error.code);
  const { name, description, instructions, model } = agent.value;
  const edited = await editAgent(deps, owner, agentId, { name, description, instructions, model: model.id, toolIds });
  if (!edited.ok) throw new Error(edited.error.code);
  for (const toolId of toolIds) {
    const asked = await setAgentToolAccess(deps, owner, { agentId, toolId, level: "ask" });
    if (!asked.ok) throw new Error(asked.error.code);
  }
}

/**
 * #386: the run of `agentId` for the message at `triggerSeq`, working its first generation, that asked the Room to
 * approve `create_issue` of the Tool `toolId` with `args`, as the model would: the run waits `awaiting_approval`.
 */
export async function askApproval(
  deps: TestDeps,
  owner: AuthContext,
  input: { roomId: string; agentId: string; triggerSeq: number; toolId: string; args: Record<string, unknown> },
): Promise<{ runId: string; approvalId: string; permissionsVersion: number }> {
  const [run] = await queueRuns(deps, owner, {
    roomId: input.roomId,
    triggerSeq: input.triggerSeq,
    agentIds: [input.agentId],
  });
  if (!run) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const begun = await beginGeneration(deps, owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const requested = await requestApproval(deps, owner, {
    runId: run.runId,
    park: 1,
    permissionsVersion: begun.value.permissionsVersion,
    action: { toolId: input.toolId, toolName: "Linear", operation: "create_issue", args: input.args },
    ttlMs: 60_000,
  });
  if (!requested.ok || requested.value.kind !== "requested") throw new Error("the approval was not requested");
  return {
    runId: run.runId,
    approvalId: requested.value.approvalId,
    permissionsVersion: begun.value.permissionsVersion,
  };
}

/** #405: the Tool's server refuses the token it holds during a run, as the run's call records it, at `deps.clock`. */
export async function refuseToolToken(deps: TestDeps, owner: AuthContext, toolId: string) {
  const record = await findToolRecord(deps.db, owner, toolId);
  if (!record) throw new Error("no Tool");
  await markToolNeedsReconnecting(deps, owner, record, record.credentialGrant);
}

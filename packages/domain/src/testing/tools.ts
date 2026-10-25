import { createMcpToolServer } from "../adapters/mcp/mcp-tool-server.ts";
import { editAgent } from "../modules/agents/edit-agent.ts";
import { getAgent } from "../modules/agents/get-agent.ts";
import { classifyToolOperations } from "../modules/library/classify-tool-operations.ts";
import { createTool } from "../modules/library/create-tool.ts";
import { markToolNeedsReconnecting } from "../modules/library/room-tools.ts";
import { findToolRecord } from "../modules/library/tools.repo.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { ToolServer } from "../ports/tool-server.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeLinearMcpServer } from "./fake-linear-mcp-server.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** #384: the real client of the Tools, allowed to reach the fake Linear on this machine over plain HTTP. */
export const toolServerFor = (linear: FakeLinearMcpServer): ToolServer =>
  createMcpToolServer({ allowedHosts: [linear.host] });

/**
 * #384: a Tool of `owner`'s workspace bound to the fake Linear with `token`, its audience the workspace or the
 * Collection `audienceCollectionId`, and the operations in `read` marked "Read" by the Owner; the rest stay "Needs
 * approval". `deps.toolServer` must reach the fake (`toolServerFor`).
 */
export async function linearTool(
  deps: TestDeps,
  owner: AuthContext,
  linear: FakeLinearMcpServer,
  input: { token: string; name?: string; audienceCollectionId?: string | null; read?: string[] },
): Promise<string> {
  const created = await createTool(deps, owner, {
    name: input.name ?? "Linear",
    serverUrl: linear.url,
    token: input.token,
    accountName: "agora-bot@acme.test",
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

/** #384: the agent `agentId`, as it is, given `toolIds` in a new version. */
export async function giveAtlasTools(deps: TestDeps, owner: AuthContext, agentId: string, toolIds: string[]) {
  const agent = await getAgent(deps, owner, agentId);
  if (!agent.ok) throw new Error(agent.error.code);
  const { name, description, instructions, model } = agent.value;
  const edited = await editAgent(deps, owner, agentId, { name, description, instructions, model: model.id, toolIds });
  if (!edited.ok) throw new Error(edited.error.code);
}

/** #405: the Tool's server refuses the token it holds during a run, as the run's call records it, at `deps.clock`. */
export async function refuseToolToken(deps: TestDeps, owner: AuthContext, toolId: string) {
  const record = await findToolRecord(deps.db, owner, toolId);
  if (!record) throw new Error("no Tool");
  await markToolNeedsReconnecting(deps, owner, record, record.credentialGrant);
}

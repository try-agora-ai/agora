import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolEntry } from "../rooms/index.ts";
import { giveNewToolToAgents } from "./agent-tool-access.ts";
import { findCollectionRecord, holdCollectionRecord } from "./library.repo.ts";
import { logToolChange } from "./library-log.ts";
import { type ToolServerRefusal, type ToolView, toolServerRefusal, toolViews } from "./tool-view.ts";
import { findToolRecord, insertTool, syncToolOperations } from "./tools.repo.ts";

export type CreateToolInput = {
  name: string;
  serverUrl: string;
  token: string;
  accountName: string;
  /** The Collection of the audience; `null` for the whole workspace (P6). */
  audienceCollectionId: string | null;
  /** #1401 (ADR-0166): the prefix of its actions the Owner asked for; suggested when absent. */
  prefix?: string;
};

export type CreateToolError =
  | { code: "forbidden" }
  | { code: "audience_not_found" }
  | { code: "provider_unavailable" }
  | ToolServerRefusal;

type CreateDeps = Pick<Deps, "db" | "clock" | "logger" | "toolServer" | "connectionCredentials">;

/**
 * An Owner binds a Tool to a remote MCP server with the token of a dedicated account (#382, P5). The operations are
 * listed with the token just received, before it is kept (E3: the API never reads a token from the vault), and each one
 * starts "Needs approval" (P7). A refused address, server or token keeps nothing. Then the vault keeps the token, and
 * the Tool, its Connection, its operations and the entry in the log of audit are written in one transaction, with the
 * role read again: the server and the vault took their time, and an Owner demoted meanwhile does not get the Tool.
 */
export async function createTool(
  deps: CreateDeps,
  auth: AuthContext,
  input: CreateToolInput,
): Promise<Result<ToolView, CreateToolError>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "forbidden" });
  const audience = input.audienceCollectionId;
  if (audience !== null && !(await findCollectionRecord(deps.db, auth, audience))) {
    return err({ code: "audience_not_found" });
  }

  const listed = await deps.toolServer.listOperations({ url: input.serverUrl, token: input.token });
  if (!listed.ok) return err(toolServerRefusal(listed.error));

  const now = deps.clock.now();
  const toolId = uuidv7(now);
  const connectionId = uuidv7(now);
  const stored = await deps.connectionCredentials.storeToken({
    workspaceId: auth.workspaceId,
    connectionId,
    token: input.token,
    accountName: input.accountName,
  });
  if (!stored.ok) return err({ code: "provider_unavailable" });
  const { credentialId } = stored.value;

  const created = await deps.db.transaction(async (tx) => {
    // ADR-0026: the workspace row first, then the Collection of the audience, held so it is not removed meanwhile.
    const held = await holdActiveRole(tx, auth, auth.userId);
    if (!held || !canManageTools({ role: held })) return err({ code: "forbidden" as const });
    if (audience !== null && !(await holdCollectionRecord(tx, auth, audience))) {
      return err({ code: "audience_not_found" as const });
    }
    await insertTool(tx, auth, {
      id: toolId,
      connectionId,
      name: input.name,
      serverUrl: input.serverUrl,
      audienceCollectionId: audience,
      accountName: input.accountName,
      credentialId,
      now,
      authMethod: "api_key",
      ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    });
    await syncToolOperations(tx, auth, toolId, listed.value, now);
    await insertToolEntry(tx, auth, { id: uuidv7(now), type: "tool.created", toolId, createdAt: now });
    // ADR-0168: a new Tool is every active agent's, at "Read and write"; the Owner narrows it after.
    await giveNewToolToAgents(tx, auth, { toolId, now });
    const record = await findToolRecord(tx, auth, toolId);
    const [view] = record ? await toolViews(tx, auth, [record]) : [];
    if (!view) throw new Error("a Tool just inserted is not found");
    return ok(view);
  });
  if (!created.ok) {
    // The vault kept a token for a Tool that will not exist: retired, so none is left behind (ADR-0024).
    const retired = await deps.connectionCredentials.retire({ workspaceId: auth.workspaceId, credentialId });
    if (!retired.ok) {
      deps.logger.warn("tool credential not retired", {
        workspaceId: toPublicId("workspace", auth.workspaceId),
        credentialId: toPublicId("credential", credentialId),
      });
    }
    return created;
  }
  logToolChange(deps, auth, "create", { toolId, operations: created.value.operations.length });
  return created;
}

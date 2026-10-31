import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolEntry } from "../rooms/index.ts";
import { logToolChange } from "./library-log.ts";
import { lockToolRecord, markToolRetired, removeToolAccounts } from "./tools.repo.ts";

/**
 * An Owner retires a Tool (#382): it and its Connection are marked (ADR-0024), with the entry in the log of audit, and
 * then the vault retires its credential, outside the transaction. A vault that does not answer leaves the token kept,
 * which nothing reads any more: the Tool is retired, and the line says which credential stayed.
 */
export async function retireTool(
  deps: Pick<Deps, "db" | "clock" | "logger" | "connectionCredentials">,
  auth: AuthContext,
  input: { toolId: string },
): Promise<Result<void, { code: "tool_not_found" }>> {
  const now = deps.clock.now();
  const retired = await deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "tool_not_found" as const });
    await markToolRetired(tx, auth, record, now);
    // #624: the personal accounts go with it; the vault retires them with the workspace's credential.
    await removeToolAccounts(tx, auth, record.id, now);
    await insertToolEntry(tx, auth, { id: uuidv7(now), type: "tool.retired", toolId: record.id, createdAt: now });
    return ok(record.credentialId);
  });
  if (!retired.ok) return retired;
  logToolChange(deps, auth, "retire", { toolId: input.toolId });
  const credentialId = retired.value;
  const vault = await deps.connectionCredentials.retire({ workspaceId: auth.workspaceId, credentialId });
  if (!vault.ok) {
    deps.logger.warn("tool credential not retired", {
      workspaceId: toPublicId("workspace", auth.workspaceId),
      credentialId: toPublicId("credential", credentialId),
    });
  }
  return ok(undefined);
}

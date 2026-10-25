import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolEntry } from "../rooms/index.ts";
import { logToolChange } from "./library-log.ts";
import { type ToolServerRefusal, type ToolView, toolServerRefusal, toolViews } from "./tool-view.ts";
import { findToolRecord, lockToolRecord, setToolConnectionAccount, syncToolOperations } from "./tools.repo.ts";

type ReplaceDeps = Pick<Deps, "db" | "clock" | "logger" | "toolServer" | "connectionCredentials">;

/**
 * "Update list" (#382, E3): an Owner gives the Tool a token, the same or a new one, and its operations are read again
 * with it, before it is kept, because the API never reads a token from the vault. An operation the server still offers
 * keeps its classification, a new one starts "Needs approval" (P7), and one it stopped offering leaves. A refusal keeps
 * the token the vault had. `accountName`, when given, is the account the new token is of; the Connection then shows
 * who gave it and when.
 */
export async function replaceToolToken(
  deps: ReplaceDeps,
  auth: AuthContext,
  input: { toolId: string; token: string; accountName?: string | undefined },
): Promise<Result<ToolView, { code: "tool_not_found" | "provider_unavailable" } | ToolServerRefusal>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  const found = await findToolRecord(deps.db, auth, input.toolId);
  if (!found) return err({ code: "tool_not_found" });

  const listed = await deps.toolServer.listOperations({ url: found.serverUrl, token: input.token });
  if (!listed.ok) return err(toolServerRefusal(listed.error));
  const now = deps.clock.now();
  const updated = await deps.db.transaction(async (tx) => {
    const held = await holdActiveRole(tx, auth, auth.userId);
    if (!held || !canManageTools({ role: held })) return err({ code: "tool_not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "tool_not_found" as const });
    const accountName = input.accountName ?? record.accountName;
    // #382, 1st review: the vault is written here, under the role read again and the Tool's row locked, rather than
    // before the transaction: a person demoted while the server listed changes nothing, and of two replacements the
    // vault keeps the token of the one whose account and operations the row shows. It is our own service, not a
    // third party's, and its call has its own deadline; a failure rolls the row back with the vault untouched.
    const replaced = await deps.connectionCredentials.replaceToken({
      workspaceId: auth.workspaceId,
      credentialId: record.credentialId,
      token: input.token,
      accountName,
    });
    if (!replaced.ok) {
      // The credential gone is the Tool retired meanwhile: its Connection went with it.
      return err({
        code:
          replaced.error.code === "credential_not_found"
            ? ("tool_not_found" as const)
            : ("provider_unavailable" as const),
      });
    }
    const operations = await syncToolOperations(tx, auth, record.id, listed.value, now);
    await setToolConnectionAccount(tx, auth, record.connectionId, { accountName, now });
    await insertToolEntry(tx, auth, {
      id: uuidv7(now),
      type: "tool.token_replaced",
      toolId: record.id,
      createdAt: now,
    });
    const [view] = await toolViews(tx, auth, [{ ...record, accountName, connectedBy: auth.userId, connectedAt: now }]);
    if (!view) throw new Error("a Tool changed has no view");
    return ok({ view, operations });
  });
  if (!updated.ok) return updated;
  logToolChange(deps, auth, "replace token", { toolId: input.toolId, operations: updated.value.operations });
  return ok(updated.value.view);
}

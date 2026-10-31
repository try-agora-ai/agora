import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { insertToolEntry } from "../rooms/index.ts";
import { logToolChange } from "./library-log.ts";
import { type ToolServerRefusal, type ToolView, toolServerRefusal, toolViews } from "./tool-view.ts";
import {
  findToolRecord,
  lockToolRecord,
  setToolConnectionAccount,
  syncToolOperations,
  type ToolRecord,
} from "./tools.repo.ts";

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
): Promise<
  Result<
    ToolView,
    { code: "tool_not_found" | "provider_unavailable" | "tool_auth_method_mismatch" } | ToolServerRefusal
  >
> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "tool_not_found" });
  const found = await findToolRecord(deps.db, auth, input.toolId);
  if (!found) return err({ code: "tool_not_found" });
  // #642: the tokens of a Tool of OAuth come from the server's OAuth and are renewed by the vault; it is reconnected.
  if (found.authMethod !== "api_key") return err({ code: "tool_auth_method_mismatch" });

  const listed = await deps.toolServer.listOperations({ url: found.serverUrl, token: input.token });
  if (!listed.ok) return err(toolServerRefusal(listed.error));
  const now = deps.clock.now();
  const updated = await deps.db.transaction(async (tx) => {
    const held = await holdActiveRole(tx, auth, auth.userId);
    if (!held || !canManageTools({ role: held })) return err({ code: "tool_not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "tool_not_found" as const });
    const accountName = input.accountName ?? record.accountName;
    // The vault is written under the role read again and the Tool's row locked, so a person demoted while the server
    // listed changes nothing. It is our own service, with its own deadline, not a third party's; a failure rolls the
    // row back, and the grant keeps a write that outlives the deadline from landing over a newer one (`writeToken`).
    const replaced = await writeToken(deps, auth, record, { token: input.token, accountName });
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
    await setToolConnectionAccount(tx, auth, record.connectionId, { accountName, grant: replaced.value.grant, now });
    await insertToolEntry(tx, auth, {
      id: uuidv7(now),
      type: "tool.token_replaced",
      toolId: record.id,
      createdAt: now,
    });
    const [view] = await toolViews(tx, auth, [
      { ...record, accountName, connectedBy: auth.userId, connectedAt: now, credentialGrant: replaced.value.grant },
    ]);
    if (!view) throw new Error("a Tool changed has no view");
    return ok({ view, operations });
  });
  if (!updated.ok) return updated;
  logToolChange(deps, auth, "replace token", { toolId: input.toolId, operations: updated.value.operations });
  return ok(updated.value.view);
}

/**
 * Puts the token in the vault under the grant the Tool's row shows, so a write that outlived its replacement's deadline
 * and reaches the vault after a newer one is refused. A grant moved on means such a write landed first, or a commit
 * failed after its write: neither is what the row records, and the caller holds the row's lock, so its write is the
 * one recorded next. It names the vault's grant once, to write over it.
 */
async function writeToken(
  deps: ReplaceDeps,
  auth: AuthContext,
  record: ToolRecord,
  change: { token: string; accountName: string },
) {
  const write = (grant: number) =>
    deps.connectionCredentials.replaceToken({
      workspaceId: auth.workspaceId,
      credentialId: record.credentialId,
      grant,
      ...change,
    });
  const replaced = await write(record.credentialGrant);
  if (replaced.ok || replaced.error.code !== "credential_superseded") return replaced;
  return write(replaced.error.grant);
}

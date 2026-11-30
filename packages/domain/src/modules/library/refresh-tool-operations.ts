import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";
import { diffToolOperations, hasUniqueNames } from "./tool-operation-diff.ts";
import {
  applyToolOperationsDiff,
  dangerouslyListActiveTools,
  findToolRecord,
  listKeptToolOperations,
  lockToolRecord,
  markNeedsReconnecting,
} from "./tools.repo.ts";

type RefreshDeps = Pick<Deps, "db" | "clock" | "logger" | "toolServer"> & { toolTokens: ToolTokens };

/** #1407: what one refresh did, as counts for its line; never a name, an address or a description (ADR-0014). */
export type ToolOperationsRefresh = { tools: number; added: number; changed: number; removed: number; failed: number };

/**
 * #1407 (ADR-0063, amended): the Run Worker reads again the list of every active Tool, with the token the vault keeps
 * for the workspace's Connection, and applies what changed, recorded in the Tool's changes. A Tool already waiting to
 * be reconnected is not read: its token was refused. A failure changes nothing; a token refused (401 or 403) marks the
 * Tool "Needs reconnecting", as a run's refusal does (#384). Only a whole list is applied: the server's client reads
 * every page or fails. Safe to run twice in a row: the second finds nothing.
 */
export async function refreshToolOperations(deps: RefreshDeps): Promise<ToolOperationsRefresh> {
  const counts: ToolOperationsRefresh = { tools: 0, added: 0, changed: 0, removed: 0, failed: 0 };
  let after: string | undefined;
  for (;;) {
    const page = await dangerouslyListActiveTools(deps.db, after);
    for (const each of page) {
      const outcome = await refreshTool(deps, { workspaceId: each.workspaceId }, each.id);
      if (outcome === "skipped") continue;
      counts.tools += 1;
      if (outcome === "failed") counts.failed += 1;
      else {
        counts.added += outcome.added;
        counts.changed += outcome.changed;
        counts.removed += outcome.removed;
      }
    }
    const last = page.at(-1);
    if (!last || page.length < 100) return counts;
    after = last.id;
  }
}

async function refreshTool(
  deps: RefreshDeps,
  scope: WorkspaceScope,
  toolId: string,
): Promise<"skipped" | "failed" | { added: number; changed: number; removed: number }> {
  const record = await findToolRecord(deps.db, scope, toolId);
  if (!record || record.needsReconnectingGrant === record.credentialGrant) return "skipped";
  const token = await deps.toolTokens.readToolToken({
    workspaceId: scope.workspaceId,
    credentialId: record.credentialId,
  });
  if (!token.ok) return "failed";
  // Outside any transaction: the server may take its time, and the row is locked only to apply what it said.
  const listed = await deps.toolServer.listOperations({ url: record.serverUrl, token: token.value.token });
  if (!listed.ok) {
    if (listed.error.code === "token_refused") {
      const marked = await markNeedsReconnecting(deps.db, scope, {
        connectionId: record.connectionId,
        credentialId: record.credentialId,
        grant: token.value.grant,
        at: deps.clock.now(),
      });
      if (marked) deps.logger.warn("tool needs reconnecting", { toolId: toPublicId("tool", record.id) });
    }
    return "failed";
  }
  if (!hasUniqueNames(listed.value)) return "failed";
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    // The list read is applied only to the Tool as it holds the token it was read with: retired, given another token
    // or reconnected meanwhile, the reading is dropped and the list stays as the newer change left it.
    const locked = await lockToolRecord(tx, scope, toolId);
    if (
      !locked ||
      locked.credentialId !== record.credentialId ||
      // The grant of the token the vault gave, not the row's as read before it: a write to the vault whose commit
      // failed leaves the vault a grant ahead of the row (`replaceToolToken`), and a renewal keeps the grant.
      locked.credentialGrant !== token.value.grant ||
      locked.needsReconnectingGrant === locked.credentialGrant
    ) {
      return "skipped" as const;
    }
    const diff = diffToolOperations(await listKeptToolOperations(tx, scope, toolId), listed.value);
    await applyToolOperationsDiff(tx, scope, toolId, diff, now);
    return { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length };
  });
}

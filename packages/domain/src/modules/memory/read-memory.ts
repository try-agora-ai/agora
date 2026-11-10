import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canConfirmMemory, canEraseMemory, canManageRoomMemory, canManageWorkspace } from "../policy/index.ts";
import { findChain, listForgottenItems, listPanelItems, type MemoryItemView } from "./memory.repo.ts";
import { type MemoryAccess, readMemoryAccess } from "./memory-access.ts";
import { readRoomCheckpoint } from "./room-checkpoint.ts";

const withPermission = (auth: AuthContext, access: MemoryAccess) => (item: MemoryItemView) => ({
  ...item,
  canErase: !item.erased && canEraseMemory(auth, { ...access, confirmedBy: item.confirmedBy }),
});

/**
 * The panel "Room memory" (ADR-0110): the Room's active items, newest first, for whoever reads the Room, and what the
 * person may do. Anyone else, or a Room of another workspace, gets `room_not_found`.
 */
export async function listRoomMemory(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { roomId: string; forContext?: boolean },
) {
  return deps.db.transaction(
    async (tx) => {
      const access = await readMemoryAccess(tx, deps.logger, auth, input.roomId);
      if (!access.ok) return access;
      const checkpoint = await readRoomCheckpoint(deps, auth, input, tx);
      const panel = await listPanelItems(tx, auth, input.roomId);
      const now = deps.clock.now();
      const effective: MemoryItemView[] = [];
      for (const head of panel) {
        if (head.status === "conflicted") {
          effective.push(head);
          continue;
        }
        // ADR-0116: select by validity without losing durable per-version invalidation or recording-time closure.
        const chain =
          head.status === "active" && head.validFrom <= now && (head.validTo === null || head.validTo > now)
            ? [head]
            : await findChain(tx, auth, input.roomId, head.id);
        const current = chain.find(
          (version) =>
            !version.erased &&
            !version.conflictWithId &&
            ["active", "superseded", "suspended"].includes(version.status) &&
            version.validFrom <= now &&
            (version.validTo === null || version.validTo > now),
        );
        if (current) effective.push({ ...current, status: current.contestedAt ? "suspended" : "active" });
        if (head.status === "suspended") {
          // A future version may be contested directly, while its uncontested predecessor still holds today.
          const contested = chain.find((version) => version.id === head.contestedVersionId) ?? head;
          if (contested.id !== current?.id && (contested.validTo === null || contested.validTo > now))
            effective.push({ ...contested, status: "suspended" });
        }
      }
      // ADR-0116: invalidated memory can stay visible for inspection but never feeds a derived context.
      const items = input.forContext
        ? effective.filter(
            (item) =>
              access.value.memoryEnabled &&
              item.status === "active" &&
              item.validFrom <= now &&
              (item.validTo === null || item.validTo > now),
          )
        : effective;
      const forgotten = input.forContext ? [] : await listForgottenItems(tx, auth, input.roomId);
      const reachableForgotten = [];
      for (const item of forgotten) {
        const permitted = withPermission(auth, access.value)(item);
        // ADR-0116: a system replacement does not take away the former human confirmer's right to erase the chain.
        const chain = permitted.canErase ? [] : await findChain(tx, auth, input.roomId, item.id);
        if (permitted.canErase || chain.some((version) => withPermission(auth, access.value)(version).canErase))
          reachableForgotten.push(permitted);
      }
      return ok({
        enabled: access.value.memoryEnabled,
        roomEnabled: access.value.roomEnabled,
        workspaceEnabled: access.value.workspaceEnabled,
        canManageWorkspace: canManageWorkspace(auth),
        coverage: {
          latestEvidenceSeq: items
            .flatMap((item) => item.sourceSeqs)
            .reduce<number | null>((latest, seq) => (latest === null ? seq : Math.max(latest, seq)), null),
          processedThroughSeq: checkpoint.ok ? (checkpoint.value.snapshot?.throughSeq ?? null) : null,
        },
        continuity: {
          summary: checkpoint.ok ? (checkpoint.value.snapshot?.summary ?? null) : null,
          pending: checkpoint.ok && checkpoint.value.gap,
        },
        canChange: canConfirmMemory(auth, access.value),
        canManage: canManageRoomMemory(auth, access.value),
        items: items.map(withPermission(auth, access.value)),
        // ADR-0110: Forget, which any member may do, never takes away the right to delete permanently.
        forgotten: reachableForgotten,
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** History: every version of the item's chain, newest first, the replaced, forgotten and emptied ones included. */
export async function readMemoryHistory(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; memoryId: string },
) {
  return deps.db.transaction(
    async (tx) => {
      const access = await readMemoryAccess(tx, deps.logger, auth, input.roomId);
      if (!access.ok) return access;
      const chain = await findChain(tx, auth, input.roomId, input.memoryId);
      if (chain.length === 0) return err({ code: "memory_not_found" } as const);
      return ok(chain.map(withPermission(auth, access.value)));
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

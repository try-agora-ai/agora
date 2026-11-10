import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { advanceMaintenance, readMaintenance } from "./maintenance.repo.ts";
import { ROOM_MEMORY_CAP } from "./mark-memory.ts";
import { listPanelItems } from "./memory.repo.ts";

export const HYGIENE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** ADR-0116: age is not falsity. Expired/future heads still occupy the cap and participate in dedupe. */
export async function inspectMaintenanceHygiene(
  tx: Tx,
  actor: WorkspaceScope,
  roomId: string,
  cursor: number,
  now: Date,
) {
  const state = await readMaintenance(tx, actor, roomId);
  if (state && now.getTime() - state.hygieneAt.getTime() < HYGIENE_INTERVAL_MS) return undefined;
  const items = await listPanelItems(tx, actor, roomId);
  const report = {
    activeItems: items.length,
    expiredItems: items.filter((item) => item.validTo !== null && item.validTo <= now).length,
    futureItems: items.filter((item) => item.validFrom > now).length,
    suspendedItems: items.filter((item) => item.status === "suspended").length,
    conflictedItems: items.filter((item) => item.status === "conflicted").length,
    saturated: items.length >= ROOM_MEMORY_CAP,
  };
  await advanceMaintenance(tx, actor, roomId, cursor, now, now);
  return report;
}

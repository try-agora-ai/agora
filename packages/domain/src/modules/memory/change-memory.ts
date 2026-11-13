import type { MemoryKind } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok } from "../../platform/result.ts";
import { canEraseMemory, canRetractMemory } from "../policy/index.ts";
import { appendEvent } from "../rooms/index.ts";
import { invalidateRoomCheckpoints } from "./checkpoint.repo.ts";
import { eraseChain, findChain, findItem, type MemoryRetractReason, retractItem, suspendItem } from "./memory.repo.ts";
import { changeMemoryAccess, type MemoryAccess, type MemoryChangeError } from "./memory-access.ts";

type ItemChange = { roomId: string; eventId: string; memoryId: string };

/** Launch pack: "Undo" on the "Memory updated" card, or Forget with a reason, invalidates the item as of now. */
type ForgetChange = ItemChange & { reason?: MemoryRetractReason | undefined; note?: string | undefined };

type ChangeRefusal = { code: "memory_not_found" } | { code: "not_allowed" };

/** ADR-0116: an exception to today's version also invalidates its already recorded future replacement. */
async function changingItem(tx: Tx, auth: AuthContext, input: ItemChange, now: Date) {
  const item = await findItem(tx, auth, input.roomId, input.memoryId);
  if (
    item?.status === "superseded" &&
    !item.erased &&
    !item.conflictWithId &&
    item.validTo !== null &&
    item.validTo > now
  ) {
    const chain = await findChain(tx, auth, input.roomId, item.id);
    const head = chain[0];
    return head
      ? {
          item,
          head,
          affectedIds: chain
            .slice(0, chain.findIndex((version) => version.id === item.id) + 1)
            .map((version) => version.id),
        }
      : undefined;
  }
  return item ? { item, head: item, affectedIds: [item.id] } : undefined;
}

/**
 * Forget (ADR-0110): any active member retracts an active item, visibly in the timeline. It leaves the panel and the
 * index; the row stays, so the history shows it existed.
 */
export async function forgetMemory(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ForgetChange,
) {
  const why = input.reason && { reason: input.reason, note: input.note?.trim() || null };
  const payload: { memoryId: string; kind: MemoryKind } = { memoryId: input.memoryId, kind: "decision" };
  const result = await appendEvent<ChangeRefusal | MemoryChangeError>(
    deps,
    auth,
    { roomId: input.roomId, eventId: input.eventId, type: "memory.retracted", author: author(auth), payload },
    {
      authorize: (tx) => changeMemoryAccess(tx, deps.logger, auth, input.roomId, canRetractMemory),
      change: async (tx) => {
        const item = (await changingItem(tx, auth, input, deps.clock.now()))?.head;
        if (!item || !["active", "suspended", "conflicted"].includes(item.status) || item.erased)
          return err({ code: "memory_not_found" });
        payload.kind = item.kind;
        payload.memoryId = item.id;
        await retractItem(tx, auth, input.roomId, item.id, deps.clock.now(), why);
        await invalidateRoomCheckpoints(tx, auth, input.roomId, deps.clock.now());
        return ok(undefined);
      },
    },
  );
  if (result.ok && !result.value.resent)
    deps.logger.info("memory lifecycle", { action: "retracted", ...(why && { reason: why.reason }) });
  return result;
}

/**
 * Delete permanently (ADR-0110): an admin of the Room, or who confirmed the item, empties the text of its whole chain
 * by an UPDATE (ADR-0024). The event carries the id only, so nothing of the text is left in the log.
 */
export async function eraseMemory(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ItemChange,
) {
  const payload: { memoryId: string; kind: MemoryKind } = { memoryId: input.memoryId, kind: "decision" };
  let access: MemoryAccess | undefined;
  const result = await appendEvent<ChangeRefusal | MemoryChangeError>(
    deps,
    auth,
    { roomId: input.roomId, eventId: input.eventId, type: "memory.erased", author: author(auth), payload },
    {
      authorize: async (tx) => {
        const read = await changeMemoryAccess(tx, deps.logger, auth, input.roomId);
        if (read.ok) access = read.value;
        return read;
      },
      change: async (tx) => {
        const item = await findItem(tx, auth, input.roomId, input.memoryId);
        if (item === undefined || item.erased) return err({ code: "memory_not_found" });
        if (!access || !canEraseMemory(auth, { ...access, confirmedBy: item.confirmedBy }))
          return err({ code: "not_allowed" });
        payload.kind = item.kind;
        await eraseChain(tx, auth, input.roomId, item.id, deps.clock.now());
        await invalidateRoomCheckpoints(tx, auth, input.roomId, deps.clock.now());
        return ok(undefined);
      },
    },
  );
  if (result.ok && !result.value.resent) deps.logger.info("memory lifecycle", { action: "erased" });
  return result;
}

const author = (auth: AuthContext) => ({ type: "user" as const, id: auth.userId });

/** ADR-0116: a contest is a suspension and reprocessing request, never evidence for an alternative. */
export async function contestMemory(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ItemChange,
) {
  const payload: { memoryId: string; kind: MemoryKind } = { memoryId: input.memoryId, kind: "decision" };
  const result = await appendEvent<ChangeRefusal | MemoryChangeError>(
    deps,
    auth,
    { roomId: input.roomId, eventId: input.eventId, type: "memory.contested", author: author(auth), payload },
    {
      authorize: (tx) => changeMemoryAccess(tx, deps.logger, auth, input.roomId, canRetractMemory),
      change: async (tx) => {
        const selected = await changingItem(tx, auth, input, deps.clock.now());
        const item = selected?.head;
        if (!item || !["active", "conflicted", "suspended"].includes(item.status) || item.erased)
          return err({ code: "memory_not_found" });
        if (!selected) return err({ code: "memory_not_found" });
        payload.kind = selected.item.kind;
        payload.memoryId = selected.item.id;
        await suspendItem(tx, auth, input.roomId, item.id, deps.clock.now(), selected.item.id, selected.affectedIds);
        await invalidateRoomCheckpoints(tx, auth, input.roomId, deps.clock.now());
        return ok(undefined);
      },
    },
  );
  if (result.ok && !result.value.resent) deps.logger.info("memory lifecycle", { action: "contested" });
  return result;
}

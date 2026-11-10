import { MEMORY_STATEMENT_MAX, MEMORY_STATEMENT_MIN, type MemoryKind, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { holdWorkspaceRoomMemory } from "../identity/index.ts";
import {
  announceRoomEvent,
  appendEventIn,
  findEventBySeq,
  findMembership,
  type NewRoomEvent,
  type RoomEvent,
} from "../rooms/index.ts";
import { invalidateRoomCheckpoints } from "./checkpoint.repo.ts";
import {
  closeSupersededItem,
  findItem,
  hasLiveStatement,
  insertConfirmedItem,
  listActiveItems,
} from "./memory.repo.ts";
import { changeMemoryAccess, type MemoryChangeError } from "./memory-access.ts";
import { looksSensitive, MEMORY_SIMILAR_FROM, similarity, statementHash } from "./statement.ts";

/** ADR-0110: a Room keeps at most this many active items; the panel asks to forget or replace one. */
export const ROOM_MEMORY_CAP = 150;
/** ADR-0110: an active item this alike is offered as "Replace it?" instead of a second one. */
const SIMILAR_SHOWN = 3;

type Similar = { id: string; statement: string };

type MarkRefusal =
  | { code: "invalid_statement" }
  | { code: "sensitive" }
  | { code: "message_not_found" }
  | { code: "memory_not_found" }
  | { code: "assignee_not_found" }
  | { code: "duplicate" }
  | { code: "memory_full" }
  | { code: "possible_duplicate"; similar: Similar[] };

export type MarkMemoryInput = {
  roomId: string;
  eventId: string;
  kind: MemoryKind;
  statement: string;
  rationale?: string | undefined;
  sourceSeq: number;
  assigneeUserId?: string | undefined;
  dueAt?: Date | undefined;
  supersedesId?: string | undefined;
  keepSimilar?: boolean | undefined;
};

/**
 * "Mark as decision" on a message (ADR-0110): the person who marks it confirms it, active at once, without a model. It
 * goes through the gates of text, sensitive data, exact and lexical dedupe and the cap, under the Room's lock, and
 * replacing closes the active item it supersedes in the same transaction. The events carry ids only.
 */
export async function markMemory(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: MarkMemoryInput,
) {
  const result = await mark(deps, auth, input);
  // The source of `agora.memory.proposal` (ADR-0014): the outcome and its code, never the text.
  deps.logger.info("memory proposal", {
    roomId: toPublicId("room", input.roomId),
    source: "manual",
    kind: input.kind,
    outcome: result.ok ? "shown" : "blocked",
    ...(!result.ok && { reason: result.error.code }),
  });
  if (!result.ok || result.value.resent) return result;
  for (const event of result.value.events) await announceRoomEvent(deps, { roomId: input.roomId, seq: event.seq });
  if (input.supersedesId !== undefined) deps.logger.info("memory lifecycle", { action: "superseded" });
  return result;
}

async function mark(deps: Pick<Deps, "db" | "clock" | "logger">, auth: AuthContext, input: MarkMemoryInput) {
  const statement = input.statement.trim();
  const rationale = input.rationale?.trim() || null;
  if (statement.length < MEMORY_STATEMENT_MIN || statement.length > MEMORY_STATEMENT_MAX)
    return err({ code: "invalid_statement" } as const);
  if (looksSensitive(statement) || (rationale !== null && looksSensitive(rationale)))
    return err({ code: "sensitive" } as const);
  const hash = statementHash(statement);
  return deps.db.transaction(async (tx) => {
    await holdWorkspaceRoomMemory(tx, auth);
    const now = deps.clock.now();
    const memoryId = uuidv7(now);
    let replaced: { id: string; kind: MemoryKind } | undefined;
    const confirmed = await appendEventIn<MarkRefusal | MemoryChangeError>(
      tx,
      deps,
      auth,
      {
        roomId: input.roomId,
        eventId: input.eventId,
        type: "memory.confirmed",
        author: { type: "user", id: auth.userId },
        payload: {
          memoryId,
          kind: input.kind,
          sourceSeqs: [input.sourceSeq],
          ...(input.supersedesId !== undefined && { supersedesId: input.supersedesId }),
        },
      },
      {
        authorize: (tx) => changeMemoryAccess(tx, deps.logger, auth, input.roomId),
        change: async (tx) => {
          const source = await findEventBySeq(tx, auth, input.roomId, input.sourceSeq);
          if (source?.type !== "message.posted") return err({ code: "message_not_found" });
          if (input.assigneeUserId !== undefined) {
            const assignee = await findMembership(tx, auth, input.roomId, input.assigneeUserId);
            if (assignee?.status !== "active") return err({ code: "assignee_not_found" });
          }
          const active = await listActiveItems(tx, auth, input.roomId);
          if (input.supersedesId !== undefined) {
            const old = await findItem(tx, auth, input.roomId, input.supersedesId);
            // Only the active item of a chain is replaced (ADR-0110).
            if (old?.status !== "active" || old.erased) return err({ code: "memory_not_found" });
            replaced = { id: old.id, kind: old.kind };
          }
          if (await hasLiveStatement(tx, auth, input.roomId, hash)) return err({ code: "duplicate" });
          const others = active.filter((item) => item.id !== replaced?.id);
          if (others.length >= ROOM_MEMORY_CAP) return err({ code: "memory_full" });
          if (replaced === undefined && !input.keepSimilar) {
            const similar = others
              .map((item) => ({ id: item.id, statement: item.statement, score: similarity(item.statement, statement) }))
              .filter((item) => item.score >= MEMORY_SIMILAR_FROM)
              .sort((a, b) => b.score - a.score)
              .slice(0, SIMILAR_SHOWN)
              .map(({ id, statement }) => ({ id, statement }));
            if (similar.length > 0) return err({ code: "possible_duplicate", similar });
          }
          if (replaced !== undefined) await closeSupersededItem(tx, auth, input.roomId, replaced.id, now);
          await insertConfirmedItem(tx, auth, {
            id: memoryId,
            roomId: input.roomId,
            kind: input.kind,
            statement,
            rationale,
            statementHash: hash,
            sourceSeqs: [input.sourceSeq],
            // Only a commitment has someone who took it on and a date (ADR-0110).
            assigneeUserId: input.kind === "commitment" ? (input.assigneeUserId ?? null) : null,
            dueAt: input.kind === "commitment" ? (input.dueAt ?? null) : null,
            supersedesId: replaced?.id ?? null,
            at: now,
          });
          if (input.supersedesId) await invalidateRoomCheckpoints(tx, auth, input.roomId, deps.clock.now());
          return ok(undefined);
        },
      },
    );
    if (!confirmed.ok) return confirmed;
    const { event, resent } = confirmed.value;
    const storedId = event.type === "memory.confirmed" ? event.payload.memoryId : memoryId;
    if (resent || replaced === undefined) return ok({ memoryId: storedId, event, events: [event], resent });
    const superseded: NewRoomEvent = {
      roomId: input.roomId,
      eventId: uuidv7(now),
      type: "memory.superseded",
      author: { type: "user", id: auth.userId },
      payload: { memoryId: replaced.id, kind: replaced.kind },
    };
    // Authorized with the confirmation, under the same lock and in the same transaction.
    const closed = await appendEventIn(tx, deps, auth, superseded, { authorize: async () => ok(undefined) });
    if (!closed.ok) throw new Error("memory.superseded was refused after its confirmation");
    const events: RoomEvent[] = [event, closed.value.event];
    return ok({ memoryId: storedId, event, events, resent });
  });
}

import { MEMORY_STATEMENT_MAX, MEMORY_STATEMENT_MIN, type MemoryItem, MemoryKind } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { holdWorkspaceRoomMemory } from "../identity/index.ts";
import { canAdmitRoomMemory } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEventIn,
  findEventBySeq,
  findMembership,
  findRoomMemoryFacts,
  type RoomEvent,
} from "../rooms/index.ts";
import { ROOM_MEMORY_CAP } from "./mark-memory.ts";
import {
  closeSupersededItem,
  findItem,
  hasLiveStatement,
  insertSystemItem,
  listPanelItems,
  markConflict,
} from "./memory.repo.ts";
import { propagateRoomMemory } from "./propagate-memory.ts";
import { looksSensitive, statementHash } from "./statement.ts";

/** ADR-0116: a system identity is scoped to one Room, without a borrowed human identity. */
export type MemorySystemActor = { type: "room_memory"; workspaceId: string; roomId: string };
type Processor = { model: string; version: string; configuration: string };
export type AdmissionInput = {
  roomId: string;
  eventId: string;
  kind: MemoryKind;
  statement: string;
  rationale?: string;
  validFrom: Date;
  validTo?: Date;
  processedFromSeq: number;
  processedThroughSeq: number;
  evidence: Array<{ seq: number; start: number; end: number; quote: string }>;
  extractor: Processor;
  verifier: Processor;
  verdict: "supported" | "ambiguous" | "unsupported";
  validatedAt: Date;
  supersedesId?: string;
  operation?: "REINFORCE" | "RESOLVE";
  resolvesId?: string;
  conflictWithId?: string;
  assigneeUserId?: string;
  dueAt?: Date;
};

type AdmissionRefusal = {
  code:
    | "conflict_unresolved"
    | "invalid_evidence"
    | "invalid_statement"
    | "sensitive"
    | "duplicate"
    | "memory_full"
    | "memory_off"
    | "room_archived"
    | "room_not_found"
    | "memory_not_found"
    | "stale_assertion"
    | "assignee_not_found";
};

/** ADR-0116: persistence gate only. #989 supplies extraction and independent semantic verification. */
async function admit(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  actor: MemorySystemActor,
  input: AdmissionInput,
  transaction?: Tx,
  events: RoomEvent[] = [],
) {
  const now = deps.clock.now();
  const statement = input.statement.trim();
  const rationale = input.rationale?.trim() || null;
  if (
    !MemoryKind.safeParse(input.kind).success ||
    statement.length < MEMORY_STATEMENT_MIN ||
    statement.length > MEMORY_STATEMENT_MAX ||
    (rationale?.length ?? 0) > 500
  )
    return err({ code: "invalid_statement" } as const);
  if (looksSensitive(statement) || (rationale !== null && looksSensitive(rationale)))
    return err({ code: "sensitive" } as const);
  const processorValid = (processor: Processor) =>
    processor.version.length <= 100 &&
    [processor.model, processor.version, processor.configuration].every(
      (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 200,
    );
  if (
    input.verdict !== "supported" ||
    !processorValid(input.extractor) ||
    !processorValid(input.verifier) ||
    !Number.isFinite(input.validatedAt.getTime()) ||
    input.validatedAt > now ||
    !Number.isFinite(input.validFrom.getTime()) ||
    (input.validTo !== undefined && (!Number.isFinite(input.validTo.getTime()) || input.validTo <= input.validFrom)) ||
    !Number.isSafeInteger(input.processedFromSeq) ||
    input.processedFromSeq < 1 ||
    !Number.isSafeInteger(input.processedThroughSeq) ||
    input.processedThroughSeq < input.processedFromSeq ||
    input.evidence.length === 0 ||
    input.evidence.length > 20
  )
    return err({ code: "invalid_evidence" } as const);
  const memoryId = uuidv7(now);
  let replaced: { id: string; kind: MemoryKind } | undefined;
  let conflict: { id: string; kind: MemoryKind } | undefined;
  let resolved: { id: string; kind: MemoryKind } | undefined;
  const change = async (tx: Tx) => {
    await holdWorkspaceRoomMemory(tx, actor);
    return appendEventIn<AdmissionRefusal>(
      tx,
      deps,
      actor,
      {
        roomId: input.roomId,
        eventId: input.eventId,
        type: "memory.admitted",
        author: { type: "system" },
        payload: {
          memoryId,
          kind: input.kind,
          sourceSeqs: [...new Set(input.evidence.map((source) => source.seq))],
          ...(input.supersedesId && { supersedesId: input.supersedesId }),
        },
      },
      {
        authorize: async (tx) => {
          const facts = await findRoomMemoryFacts(tx, actor, input.roomId);
          if (!facts || actor.roomId !== input.roomId || facts.personal) return err({ code: "room_not_found" });
          const workspaceEnabled = await holdWorkspaceRoomMemory(tx, actor);
          if (
            !canAdmitRoomMemory(actor, {
              ...facts,
              workspaceId: actor.workspaceId,
              roomId: input.roomId,
              memoryEnabled: facts.memoryEnabled && workspaceEnabled,
            })
          )
            return err({ code: facts.archived ? "room_archived" : "memory_off" });
          if (input.processedThroughSeq > facts.lastSeq) return err({ code: "invalid_evidence" });
          return ok(undefined);
        },
        change: async (tx) => {
          const evidence: NonNullable<MemoryItem["admission"]>["evidence"] = [];
          for (const span of input.evidence) {
            if (
              !Number.isSafeInteger(span.seq) ||
              span.seq < input.processedFromSeq ||
              span.seq > input.processedThroughSeq ||
              !Number.isSafeInteger(span.start) ||
              !Number.isSafeInteger(span.end) ||
              span.start < 0 ||
              span.end <= span.start ||
              span.quote.length === 0
            )
              return err({ code: "invalid_evidence" });
            const message = await findEventBySeq(tx, actor, input.roomId, span.seq);
            if (
              message?.type !== "message.posted" ||
              message.author.type === "system" ||
              span.end > message.payload.text.length ||
              message.payload.text.slice(span.start, span.end) !== span.quote ||
              message.createdAt > input.validatedAt
            )
              return err({ code: "invalid_evidence" });
            if (looksSensitive(span.quote)) return err({ code: "sensitive" });
            evidence.push({ ...span, author: message.author, assertedAt: message.createdAt.toISOString() });
          }
          if (
            (input.kind === "decision" || input.kind === "commitment") &&
            !evidence.some((source) => source.author.type === "user")
          )
            return err({ code: "invalid_evidence" });
          if (input.supersedesId !== undefined && input.conflictWithId !== undefined)
            return err({ code: "invalid_evidence" });
          const conflicting =
            input.conflictWithId === undefined
              ? undefined
              : await findItem(tx, actor, input.roomId, input.conflictWithId);
          if (
            input.conflictWithId !== undefined &&
            (!conflicting || !["active", "conflicted"].includes(conflicting.status) || conflicting.erased)
          )
            return err({ code: "memory_not_found" });
          // ADR-0116: keep both unresolved sides reachable; a third claim cannot overwrite their dispute link.
          if (conflicting?.status === "conflicted") return err({ code: "conflict_unresolved" });
          if (
            input.assigneeUserId !== undefined &&
            (await findMembership(tx, actor, input.roomId, input.assigneeUserId))?.status !== "active"
          )
            return err({ code: "assignee_not_found" });
          if (input.dueAt !== undefined && !Number.isFinite(input.dueAt.getTime()))
            return err({ code: "invalid_evidence" });
          const previous =
            input.supersedesId === undefined ? undefined : await findItem(tx, actor, input.roomId, input.supersedesId);
          if (
            input.supersedesId !== undefined &&
            (!previous ||
              !(input.operation === "RESOLVE" ? ["conflicted"] : ["active", "suspended"]).includes(previous.status) ||
              previous.erased)
          )
            return err({ code: "memory_not_found" });
          const other = input.resolvesId ? await findItem(tx, actor, input.roomId, input.resolvesId) : undefined;
          if (
            input.operation === "RESOLVE" &&
            (!previous ||
              !other ||
              other.erased ||
              other.status !== "conflicted" ||
              previous.conflictWithId !== other.id ||
              other.conflictWithId !== previous.id ||
              input.validFrom < other.validFrom ||
              !evidence.some(
                (source) =>
                  source.author.type === "user" &&
                  !previous.sourceSeqs.includes(source.seq) &&
                  !other.sourceSeqs.includes(source.seq),
              ))
          )
            return err({ code: "invalid_evidence" });
          if (
            input.operation === "REINFORCE" &&
            (!previous ||
              statementHash(previous.statement) !== statementHash(statement) ||
              input.validFrom.getTime() !== previous.validFrom.getTime() ||
              !evidence.some((source) => source.author.type === "user" && !previous.sourceSeqs.includes(source.seq)))
          )
            return err({ code: "invalid_evidence" });
          if (previous !== undefined && input.validFrom < previous.validFrom) return err({ code: "stale_assertion" });
          const hash = statementHash(statement);
          if (
            await hasLiveStatement(
              tx,
              actor,
              input.roomId,
              hash,
              input.operation !== undefined ? previous?.id : undefined,
            )
          )
            return err({ code: "duplicate" });
          if (previous === undefined && (await listPanelItems(tx, actor, input.roomId)).length >= ROOM_MEMORY_CAP)
            return err({ code: "memory_full" });
          if (previous !== undefined) {
            replaced = { id: previous.id, kind: previous.kind };
            await closeSupersededItem(tx, actor, input.roomId, previous.id, now, input.validFrom, [
              "active",
              "suspended",
              ...(input.operation === "RESOLVE" ? ["conflicted" as const] : []),
            ]);
            if (other && input.operation === "RESOLVE") {
              resolved = { id: other.id, kind: other.kind };
              await closeSupersededItem(tx, actor, input.roomId, other.id, now, input.validFrom, ["conflicted"]);
            }
          }
          await insertSystemItem(tx, actor, {
            id: memoryId,
            roomId: input.roomId,
            kind: input.kind,
            statement,
            rationale,
            statementHash: hash,
            sourceSeqs: [...new Set(evidence.map((source) => source.seq))],
            status: conflicting ? "conflicted" : "active",
            ...(conflicting && { conflictWithId: conflicting.id }),
            validFrom: input.validFrom,
            validTo: input.validTo ?? null,
            at: now,
            assigneeUserId: input.kind === "commitment" ? (input.assigneeUserId ?? null) : null,
            dueAt: input.kind === "commitment" ? (input.dueAt ?? null) : null,
            supersedesId: previous?.id ?? null,
            admission: {
              extractor: input.extractor,
              verifier: input.verifier,
              verdict: "supported",
              validatedAt: input.validatedAt.toISOString(),
              evidence,
            },
          });
          if (conflicting) {
            conflict = { id: conflicting.id, kind: conflicting.kind };
            await markConflict(tx, actor, input.roomId, conflicting.id, memoryId);
          }
          return ok(undefined);
        },
        after: async (tx, event) => {
          events.push(event);
          const transitions: Array<{ type: "memory.superseded" | "memory.conflicted"; id: string; kind: MemoryKind }> =
            [
              ...(replaced ? [{ type: "memory.superseded" as const, ...replaced }] : []),
              ...(resolved ? [{ type: "memory.superseded" as const, ...resolved }] : []),
              ...(conflict
                ? [
                    { type: "memory.conflicted" as const, id: memoryId, kind: input.kind },
                    { type: "memory.conflicted" as const, ...conflict },
                  ]
                : []),
            ];
          for (const transition of transitions) {
            const appended = await appendEventIn(
              tx,
              deps,
              actor,
              {
                roomId: input.roomId,
                eventId: uuidv7(now),
                type: transition.type,
                author: { type: "system" },
                payload: { memoryId: transition.id, kind: transition.kind },
              },
              { authorize: async () => ok(undefined) },
            );
            if (!appended.ok) throw new Error("memory lifecycle was refused after its admission");
            events.push(appended.value.event);
          }
        },
      },
    );
  };
  const result = transaction ? await change(transaction) : await deps.db.transaction(change);
  if (!transaction && result.ok && !result.value.resent)
    for (const event of events) await announceRoomEvent(deps, { roomId: input.roomId, seq: event.seq });
  return result;
}

export async function admitRoomMemory(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  actor: MemorySystemActor,
  input: AdmissionInput,
) {
  const result = await admit(deps, actor, input);
  if (result.ok) await propagateRoomMemory(deps, actor);
  deps.logger.info("memory admission", {
    operation: input.operation ?? (input.supersedesId ? "SUPERSEDE" : "ADD"),
    conflict: input.conflictWithId !== undefined,
    kind: MemoryKind.safeParse(input.kind).success ? input.kind : "invalid",
    outcome: result.ok ? (result.value.resent ? "replayed" : "admitted") : "refused",
    ...(!result.ok && { reason: result.error.code }),
  });
  return result;
}

/** ADR-0116: a maintenance batch commits its cursor and every admission in the same transaction. */
export function admitRoomMemoryIn(
  tx: Tx,
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  actor: MemorySystemActor,
  input: AdmissionInput,
  events: RoomEvent[],
) {
  return admit(deps, actor, input, tx, events);
}

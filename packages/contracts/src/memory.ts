import { z } from "zod";
import { AgentId, EventId, MemoryId, RoomId, UserId } from "./ids.ts";

// #988 (ADR-0110): the memory of a Room, short items a person confirmed, with the Room's audience.

/** The four kinds of item a Room keeps; `preference` stays out of a Room. */
export const MemoryKind = z.enum(["decision", "commitment", "fact", "open_question"]);
export type MemoryKind = z.infer<typeof MemoryKind>;

/** Where an item of the chain is: only `active` is in the panel; the others are its history. */
const MemoryStatus = z.enum([
  "suggested",
  "active",
  "superseded",
  "retracted",
  "declined",
  "expired",
  "suspended",
  "conflicted",
]);

const MemoryProcessor = z.strictObject({
  model: z.string().trim().min(1).max(200),
  version: z.string().trim().min(1).max(100),
  configuration: z.string().trim().min(1).max(200),
});

/** ADR-0116: primary evidence is checked against the original message at admission. */
const MemoryEvidence = z.strictObject({
  seq: z.number().int().positive(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  quote: z.string().min(1),
  author: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("user"), id: UserId }),
    z.strictObject({ type: z.literal("agent"), id: AgentId }),
  ]),
  assertedAt: z.iso.datetime(),
});

const MemoryAdmission = z.strictObject({
  extractor: MemoryProcessor,
  verifier: MemoryProcessor,
  verdict: z.literal("supported"),
  validatedAt: z.iso.datetime(),
  evidence: z.array(MemoryEvidence).min(1).max(20),
});

/** ADR-0110: one sentence of 15 to 280 characters, with an optional rationale of up to 500. */
export const MEMORY_STATEMENT_MIN = 15;
export const MEMORY_STATEMENT_MAX = 280;
const MEMORY_RATIONALE_MAX = 500;

/**
 * Body of `POST /rooms/:roomId/memory`, "Mark as decision" on a message: the person who marks it confirms it at once.
 * `supersedesId` replaces the active item of a chain; `keepSimilar` saves it although an active item reads alike.
 */
export const MarkMemoryBody = z.strictObject({
  eventId: EventId,
  kind: MemoryKind,
  statement: z
    .string()
    .trim()
    .min(MEMORY_STATEMENT_MIN, { error: `Use at least ${MEMORY_STATEMENT_MIN} characters.` })
    .max(MEMORY_STATEMENT_MAX, { error: `Use at most ${MEMORY_STATEMENT_MAX} characters.` }),
  rationale: z.string().trim().max(MEMORY_RATIONALE_MAX).optional(),
  /** The message it comes from, in this Room. */
  sourceSeq: z.number().int().positive(),
  /** Only for a commitment: who took it on, and by when. */
  assigneeUserId: UserId.optional(),
  dueAt: z.iso.datetime().optional(),
  supersedesId: MemoryId.optional(),
  keepSimilar: z.boolean().optional(),
});
export type MarkMemoryBody = z.infer<typeof MarkMemoryBody>;

export const MemoryParam = z.strictObject({ roomId: RoomId, memoryId: MemoryId });

/** Body of Forget and of Delete permanently: `eventId` as in a message, for the event each writes. */
export const MemoryChangeBody = z.strictObject({ eventId: EventId });

/** Launch pack: why an item was taken out of Room memory; "Undo" on the "Memory updated" card is `undo`. */
export const MemoryRetractReason = z.enum(["undo", "outdated", "wrong", "other"]);

/**
 * Body of Forget. With a `reason`, the item is invalidated as of now (its validity ends) and the reason and an
 * optional note stay on the item, never in the event (ADR-0116).
 */
export const ForgetMemoryBody = MemoryChangeBody.extend({
  reason: MemoryRetractReason.optional(),
  note: z.string().trim().max(MEMORY_STATEMENT_MAX).optional(),
});

/** Body of `PUT /rooms/:roomId/memory/settings`: an admin of the Room turns its memory on or off (D6). */
export const RoomMemorySettingsBody = z.strictObject({ enabled: z.boolean() });

/**
 * One version of an item. `statement` and `rationale` are empty once it was deleted permanently (`erased`), for the
 * whole chain. `canErase`: whether the person reading may delete it permanently, as the `policy` module decides.
 */
export const MemoryItem = z.strictObject({
  memoryId: MemoryId,
  kind: MemoryKind,
  status: MemoryStatus,
  statement: z.string(),
  rationale: z.string().nullable(),
  sourceSeqs: z.array(z.number().int().positive()),
  assigneeUserId: UserId.nullable(),
  dueAt: z.iso.datetime().nullable(),
  validFrom: z.iso.datetime(),
  validTo: z.iso.datetime().nullable(),
  recordedAt: z.iso.datetime(),
  supersededAt: z.iso.datetime().nullable(),
  supersedesId: MemoryId.nullable(),
  confirmedBy: UserId.nullable(),
  /** Absent in older responses; null identifies a legacy human item. */
  admission: MemoryAdmission.nullable().optional(),
  contestedBy: UserId.nullable().optional(),
  contestedAt: z.iso.datetime().nullable().optional(),
  reprocessRequestedAt: z.iso.datetime().nullable().optional(),
  conflictWithId: MemoryId.nullable().optional(),
  retractedBy: UserId.nullable(),
  retractedAt: z.iso.datetime().nullable(),
  /** Absent in older responses. */
  retractedReason: MemoryRetractReason.nullable().optional(),
  retractedNote: z.string().nullable().optional(),
  erased: z.boolean(),
  canErase: z.boolean(),
});
export type MemoryItem = z.infer<typeof MemoryItem>;

/**
 * Response of `GET /rooms/:roomId/memory`: the Room's active items, newest first, and what the person may do. With the
 * memory off, the items stay, read-only.
 */
export const RoomMemoryResponse = z.strictObject({
  enabled: z.boolean(),
  roomEnabled: z.boolean().optional(),
  workspaceEnabled: z.boolean().optional(),
  canManageWorkspace: z.boolean().optional(),
  /** Evidence is not a checkpoint: full conversation coverage is published by #987. */
  coverage: z
    .strictObject({
      latestEvidenceSeq: z.number().int().positive().nullable(),
      processedThroughSeq: z.number().int().nonnegative().nullable(),
    })
    .optional(),
  continuity: z.strictObject({ summary: z.string().max(6000).nullable(), pending: z.boolean() }).optional(),
  /** Marks, replaces and forgets: an active member, while the Room is not archived and its memory is on. */
  canChange: z.boolean(),
  /** Turns the memory on or off: an admin of the Room. */
  canManage: z.boolean(),
  items: z.array(MemoryItem),
  /**
   * The forgotten items the person may still delete permanently (an admin of the Room, or who confirmed each), so
   * Forget never takes that right away. Absent from older responses.
   */
  forgotten: z.array(MemoryItem).default([]),
});
export type RoomMemoryResponse = z.infer<typeof RoomMemoryResponse>;

/** Response of `GET /rooms/:roomId/memory/:memoryId/history`: every version of the item's chain, newest first. */
export const MemoryHistoryResponse = z.strictObject({ items: z.array(MemoryItem) });
export type MemoryHistoryResponse = z.infer<typeof MemoryHistoryResponse>;

/** ADR-0116: effective validity and system knowledge are separate temporal questions. */
export const MemoryRecallTime = z.strictObject({
  asOf: z.iso.datetime({ offset: true }),
  asOfBasis: z.enum(["valid", "recorded"]).default("valid"),
});

/** Immutable citation metadata; the stored event uses bare entity ids. */
export const StoredMemoryCitation = z.strictObject({
  number: z.number().int().positive(),
  sourceKind: z.literal("room_memory"),
  kind: MemoryKind,
  title: z.string(),
  snippet: z.string(),
  workspaceId: z.uuid(),
  roomId: z.uuid(),
  memoryId: z.uuid(),
  versionId: z.uuid(),
  recordedAt: z.iso.datetime(),
  validFrom: z.iso.datetime(),
  validTo: z.iso.datetime().nullable(),
  supersededAt: z.iso.datetime().nullable().optional(),
  asOf: z.iso.datetime().optional(),
  asOfBasis: z.enum(["valid", "recorded"]).optional(),
  status: z.enum(["active", "conflicted", "superseded"]),
  confirmedBy: z.uuid().nullable(),
  sources: z.array(z.strictObject({ seq: z.number().int().positive(), at: z.iso.datetime() })).min(1),
});

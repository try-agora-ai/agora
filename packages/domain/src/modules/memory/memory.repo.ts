import { type MemoryItem, MemoryKind } from "@agora/contracts";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { memoryItem } from "./memory.schema.ts";

const STATUSES = [
  "suggested",
  "active",
  "superseded",
  "retracted",
  "declined",
  "expired",
  "suspended",
  "conflicted",
] as const;
type MemoryStatus = (typeof STATUSES)[number];

/** One version of an item of a Room's memory, as the module reads it; ids are bare. */
export type MemoryItemView = {
  id: string;
  workspaceId: string;
  roomId: string | null;
  kind: MemoryKind;
  status: MemoryStatus;
  statement: string;
  rationale: string | null;
  sourceSeqs: number[];
  assigneeUserId: string | null;
  dueAt: Date | null;
  validFrom: Date;
  validTo: Date | null;
  recordedAt: Date;
  supersededAt: Date | null;
  supersedesId: string | null;
  confirmedBy: string | null;
  admission: NonNullable<MemoryItem["admission"]> | null;
  contestedBy: string | null;
  contestedAt: Date | null;
  contestedVersionId: string | null;
  reprocessRequestedAt: Date | null;
  conflictWithId: string | null;
  retractedBy: string | null;
  retractedAt: Date | null;
  retractedReason: MemoryRetractReason | null;
  retractedNote: string | null;
  erased: boolean;
};

const RETRACT_REASONS = ["undo", "outdated", "wrong", "other"] as const;
export type MemoryRetractReason = (typeof RETRACT_REASONS)[number];

const columns = {
  id: memoryItem.id,
  workspaceId: memoryItem.workspaceId,
  roomId: memoryItem.roomId,
  kind: memoryItem.kind,
  status: memoryItem.status,
  statement: memoryItem.statement,
  rationale: memoryItem.rationale,
  sourceSeqs: memoryItem.sourceSeqs,
  assigneeUserId: memoryItem.assigneeUserId,
  dueAt: memoryItem.dueAt,
  validFrom: memoryItem.validFrom,
  validTo: memoryItem.validTo,
  recordedAt: memoryItem.recordedAt,
  supersededAt: memoryItem.supersededAt,
  supersedesId: memoryItem.supersedesId,
  confirmedBy: memoryItem.confirmedBy,
  admission: memoryItem.admission,
  contestedBy: memoryItem.contestedBy,
  contestedAt: memoryItem.contestedAt,
  contestedVersionId: memoryItem.contestedVersionId,
  reprocessRequestedAt: memoryItem.reprocessRequestedAt,
  conflictWithId: memoryItem.conflictWithId,
  retractedBy: memoryItem.retractedBy,
  retractedAt: memoryItem.retractedAt,
  retractedReason: memoryItem.retractedReason,
  retractedNote: memoryItem.retractedNote,
  contentErasedAt: memoryItem.contentErasedAt,
};

type Row = Omit<MemoryItemView, "kind" | "status" | "erased" | "retractedReason"> & {
  kind: string;
  status: string;
  retractedReason: string | null;
  contentErasedAt: Date | null;
};

function toView({ contentErasedAt, ...row }: Row): MemoryItemView {
  const status = STATUSES.find((each) => each === row.status);
  // The check constraints allow only these; anything else is a broken table.
  if (!status) throw new Error(`memory_item.status has an unknown value: ${row.status}`);
  return {
    ...row,
    kind: MemoryKind.parse(row.kind),
    status,
    retractedReason: RETRACT_REASONS.find((reason) => reason === row.retractedReason) ?? null,
    erased: contentErasedAt !== null,
  };
}

const inRoom = (auth: WorkspaceScope, roomId: string) =>
  and(inWorkspace(memoryItem.workspaceId, auth), eq(memoryItem.scope, "room"), eq(memoryItem.roomId, roomId));

/** The Room's active items not deleted permanently, newest first: the panel, the cap and the similarity. */
export async function listActiveItems(db: Db | Tx, auth: WorkspaceScope, roomId: string): Promise<MemoryItemView[]> {
  const rows = await db
    .select(columns)
    .from(memoryItem)
    .where(and(inRoom(auth, roomId), eq(memoryItem.status, "active"), isNull(memoryItem.contentErasedAt)))
    .orderBy(desc(memoryItem.recordedAt), desc(memoryItem.id));
  return rows.map(toView);
}

/** The Room's forgotten items not deleted permanently, newest first: who may still delete them sees them. */
export async function listForgottenItems(db: Db | Tx, auth: AuthContext, roomId: string): Promise<MemoryItemView[]> {
  const rows = await db
    .select(columns)
    .from(memoryItem)
    .where(and(inRoom(auth, roomId), eq(memoryItem.status, "retracted"), isNull(memoryItem.contentErasedAt)))
    .orderBy(desc(memoryItem.retractedAt), desc(memoryItem.id));
  return rows.map(toView);
}

export async function findItem(db: Db | Tx, auth: WorkspaceScope, roomId: string, id: string) {
  const [row] = await db
    .select(columns)
    .from(memoryItem)
    .where(and(inRoom(auth, roomId), eq(memoryItem.id, id)));
  return row ? toView(row) : undefined;
}

/** Whether a live item of the Room already has this hash: the readable error before the unique index refuses. */
export async function hasLiveStatement(
  tx: Tx,
  auth: WorkspaceScope,
  roomId: string,
  hash: string,
  exceptId?: string,
): Promise<boolean> {
  const count = await tx.$count(
    memoryItem,
    and(
      inRoom(auth, roomId),
      eq(memoryItem.statementHash, hash),
      exceptId === undefined ? undefined : ne(memoryItem.id, exceptId),
      inArray(memoryItem.status, ["suggested", "active", "suspended", "conflicted"]),
    ),
  );
  return count > 0;
}

export type NewRoomMemoryItem = {
  id: string;
  roomId: string;
  kind: MemoryKind;
  statement: string;
  rationale: string | null;
  statementHash: string;
  sourceSeqs: number[];
  assigneeUserId: string | null;
  dueAt: Date | null;
  supersedesId: string | null;
  at: Date;
};

/** A person's mark: active at once, confirmed by who marked it (ADR-0110, D2). */
export async function insertConfirmedItem(tx: Tx, auth: AuthContext, item: NewRoomMemoryItem) {
  const { at, ...values } = item;
  await tx.insert(memoryItem).values({
    ...values,
    workspaceId: auth.workspaceId,
    scope: "room",
    status: "active",
    validFrom: at,
    recordedAt: at,
    sourceKind: "manual",
    proposedByType: "user",
    proposedById: auth.userId,
    confirmedBy: auth.userId,
    confirmedAt: at,
    createdAt: at,
  });
}

/** Closes the active item a new one replaces: it held until `at` and the system knew it until `at`. */
export async function closeSupersededItem(
  tx: Tx,
  auth: WorkspaceScope,
  roomId: string,
  id: string,
  at: Date,
  validTo = at,
  statuses: MemoryStatus[] = ["active"],
) {
  const rows = await tx
    .update(memoryItem)
    .set({
      status: "superseded",
      validTo: sql`least(${memoryItem.validTo}, ${validTo.toISOString()}::timestamptz)`,
      supersededAt: at,
    })
    .where(and(inRoom(auth, roomId), eq(memoryItem.id, id), inArray(memoryItem.status, statuses)))
    .returning({ id: memoryItem.id });
  return rows.length > 0;
}

/** Forget: the active item leaves the panel; its row stays, so the history shows it existed (ADR-0024). */
export async function retractItem(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  id: string,
  at: Date,
  why?: { reason: MemoryRetractReason; note: string | null },
) {
  const rows = await tx
    .update(memoryItem)
    .set({
      status: "retracted",
      retractedBy: auth.userId,
      retractedAt: at,
      // Launch pack: with a reason it is invalidated as a fact too: it held until now, never before it began.
      ...(why && {
        retractedReason: why.reason,
        retractedNote: why.note,
        validTo: sql`greatest(${memoryItem.validFrom}, least(${memoryItem.validTo}, ${at.toISOString()}::timestamptz))`,
      }),
    })
    .where(
      and(
        inRoom(auth, roomId),
        eq(memoryItem.id, id),
        inArray(memoryItem.status, ["active", "suspended", "conflicted"]),
        isNull(memoryItem.contentErasedAt),
      ),
    )
    .returning({ id: memoryItem.id });
  return rows.length > 0;
}

/** Every version linked to `id` by `supersedes_id`, before and after it, in the Room. */
const chainOf = (auth: WorkspaceScope, roomId: string, id: string) => sql`
  with recursive chain(id, supersedes_id) as (
    select ${memoryItem.id}, ${memoryItem.supersedesId} from ${memoryItem}
    where ${inRoom(auth, roomId)} and ${memoryItem.id} = ${id}
    union
    select m.id, m.supersedes_id from ${memoryItem} m, chain c
    where m.workspace_id = ${auth.workspaceId} and m.room_id = ${roomId}
      and (m.id = c.supersedes_id or m.supersedes_id = c.id)
  )
  select id from chain`;

/** The chain of `id`, newest first: its history. */
export async function findChain(db: Db | Tx, auth: WorkspaceScope, roomId: string, id: string) {
  const rows = await db
    .select(columns)
    .from(memoryItem)
    .where(and(inRoom(auth, roomId), sql`${memoryItem.id} in (${chainOf(auth, roomId, id)})`));
  // In the chain's own order, from the version no other replaces back to the first: two versions recorded in the same
  // instant still read in the order they replaced each other.
  const byId = new Map(rows.map((row) => [row.id, toView(row)]));
  const replaced = new Set(rows.map((row) => row.supersedesId));
  const chain: MemoryItemView[] = [];
  for (let at = rows.find((row) => !replaced.has(row.id))?.id; at !== undefined && at !== null; ) {
    const version = byId.get(at);
    if (version === undefined) break;
    chain.push(version);
    at = version.supersedesId ?? undefined;
  }
  return chain;
}

/**
 * Delete permanently (ADR-0110): an UPDATE, never a DELETE (ADR-0024), that empties the text of every version of the
 * chain, since they speak of the same thing. The rows stay, with when it was emptied.
 *
 * The status is left as it was: an active item deleted permanently stays `active`, with an empty text and no hash.
 * Every read that takes live items filters `content_erased_at is null`, as `listActiveItems` does; the prompt's index
 * and `recall_memory` (#990) must too, or they would carry an empty item.
 */
export async function eraseChain(tx: Tx, auth: AuthContext, roomId: string, id: string, at: Date) {
  await tx
    .update(memoryItem)
    .set({ statement: "", rationale: null, statementHash: null, admission: null, contentErasedAt: at })
    .where(
      and(
        inRoom(auth, roomId),
        isNull(memoryItem.contentErasedAt),
        sql`${memoryItem.id} in (${chainOf(auth, roomId, id)})`,
      ),
    );
}

/** ADR-0116: a resolved alternative may close without a successor, but still belongs to the historical record. */
export async function listRecallHeads(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  const rows = await db
    .select(columns)
    .from(memoryItem)
    .where(
      and(
        inRoom(auth, roomId),
        inArray(memoryItem.status, ["active", "suspended", "conflicted", "superseded"]),
        isNull(memoryItem.contentErasedAt),
        sql`not exists (select 1 from ${memoryItem} successor
      where successor.workspace_id = ${auth.workspaceId} and successor.room_id = ${roomId}
        and successor.supersedes_id = ${memoryItem.id})`,
      ),
    )
    .orderBy(desc(memoryItem.recordedAt), desc(memoryItem.id));
  return rows.map(toView);
}

export async function insertSystemItem(
  tx: Tx,
  auth: WorkspaceScope,
  item: NewRoomMemoryItem & {
    validFrom: Date;
    validTo: Date | null;
    status?: "active" | "conflicted";
    conflictWithId?: string;
    admission: NonNullable<MemoryItem["admission"]>;
  },
) {
  const { at, ...values } = item;
  await tx.insert(memoryItem).values({
    ...values,
    workspaceId: auth.workspaceId,
    scope: "room",
    status: item.status ?? "active",
    recordedAt: at,
    sourceKind: item.admission.evidence[0]?.author.type === "user" ? "person_message" : "agent_answer",
    proposedByType: "system",
    proposedById: null,
    createdAt: at,
  });
}

/** The read-only panel includes unresolved exceptions; context reads use active items only. */
export async function listPanelItems(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  const rows = await db
    .select(columns)
    .from(memoryItem)
    .where(
      and(
        inRoom(auth, roomId),
        inArray(memoryItem.status, ["active", "suspended", "conflicted"]),
        isNull(memoryItem.contentErasedAt),
      ),
    )
    .orderBy(desc(memoryItem.recordedAt), desc(memoryItem.id));
  return rows.map(toView);
}

export async function suspendItem(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  id: string,
  at: Date,
  versionId = id,
  affectedIds = [id],
) {
  await tx
    .update(memoryItem)
    .set({
      // ADR-0116: retain recording-time closure of old versions while invalidating their content durably.
      status: sql`case when ${eq(memoryItem.id, id)} then 'suspended' else ${memoryItem.status} end`,
      contestedBy: sql`coalesce(${memoryItem.contestedBy}, ${auth.userId})`,
      contestedAt: sql`coalesce(${memoryItem.contestedAt}, ${at.toISOString()}::timestamptz)`,
      contestedVersionId: sql`coalesce(${memoryItem.contestedVersionId}, ${versionId})`,
      reprocessRequestedAt: at,
    })
    .where(
      and(
        inRoom(auth, roomId),
        inArray(memoryItem.id, affectedIds),
        inArray(memoryItem.status, ["active", "conflicted", "suspended", "superseded"]),
        isNull(memoryItem.contentErasedAt),
      ),
    );
}

export async function markConflict(tx: Tx, auth: WorkspaceScope, roomId: string, id: string, conflictWithId: string) {
  await tx
    .update(memoryItem)
    .set({ status: "conflicted", conflictWithId })
    .where(and(inRoom(auth, roomId), eq(memoryItem.id, id), inArray(memoryItem.status, ["active", "conflicted"])));
}

/** ADR-0116: tombstones keep only source references after erasure and prevent automatic relearning. */
export async function listExcludedEvidence(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  return db
    .select({ sourceSeqs: memoryItem.sourceSeqs })
    .from(memoryItem)
    .where(
      and(
        inRoom(auth, roomId),
        or(
          eq(memoryItem.status, "retracted"),
          isNotNull(memoryItem.contestedAt),
          isNotNull(memoryItem.contentErasedAt),
        ),
      ),
    )
    .orderBy(memoryItem.id);
}

import { and, asc, desc, eq, gt, gte, inArray, like, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { isSharedRoom } from "./rooms.repo.ts";
import { auditEntry, room } from "./rooms.schema.ts";

// The log of audit (ADR-0031): only inserts and reads, never an update or a delete.

/** When the person last opened the Room as an Owner reading it, `null` if never. */
export async function findLastOwnerOpening(tx: Tx, auth: AuthContext, roomId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ createdAt: auditEntry.createdAt })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "owner.room_opened"),
        eq(auditEntry.actorId, auth.userId),
        eq(auditEntry.roomId, roomId),
      ),
    )
    .orderBy(desc(auditEntry.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

/** Appends an `owner.room_opened` entry for the caller; the log of audit only receives inserts. */
export async function insertOwnerOpening(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({
    ...values,
    workspaceId: auth.workspaceId,
    type: "owner.room_opened",
    actorId: auth.userId,
  });
}

export type OwnerOpeningRow = { userId: string; roomId: string; roomName: string; openedAt: Date };

/** The openings of Rooms by Owners in the caller's workspace, the most recent first, optionally of one Room or Owner. */
export async function listOwnerOpenings(
  db: Db,
  auth: AuthContext,
  filter: { roomId?: string | undefined; userId?: string | undefined; limit: number },
): Promise<OwnerOpeningRow[]> {
  return db
    .select({
      userId: auditEntry.actorId,
      // The Room joined below; audit_entry.room_id is nullable since the access entries (#245).
      roomId: room.id,
      roomName: room.name,
      openedAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .innerJoin(room, and(eq(room.id, auditEntry.roomId), eq(room.workspaceId, auditEntry.workspaceId)))
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "owner.room_opened"),
        isSharedRoom,
        filter.roomId === undefined ? undefined : eq(auditEntry.roomId, filter.roomId),
        filter.userId === undefined ? undefined : eq(auditEntry.actorId, filter.userId),
      ),
    )
    .orderBy(desc(auditEntry.createdAt), desc(auditEntry.id))
    .limit(filter.limit);
}

/** Every Owner with an `owner.room_opened` entry in the caller's workspace, however old: who the filter offers. */
export async function listOwnersWithOpenings(db: Db, auth: AuthContext): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: auditEntry.actorId })
    .from(auditEntry)
    .where(and(inWorkspace(auditEntry.workspaceId, auth), eq(auditEntry.type, "owner.room_opened")));
  return rows.map((row) => row.userId);
}

type AccessEntryType = "access.granted" | "access.revoked";

/** Appends an entry for an Owner granting or revoking a person's access to a Collection (#245, ADR-0045). */
export async function insertAccessEntry(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; type: AccessEntryType; collectionId: string; subjectId: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId });
}

type DomainEntryType = "domain.added" | "domain.verified" | "domain.removed";

/** #997: appends an entry for an Owner adding, verifying or removing an email domain in Security (ADR-0109). */
export async function insertDomainEntry(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; type: DomainEntryType; domain: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId });
}

export type AccessEntryRow = { type: AccessEntryType; actorId: string; subjectId: string; createdAt: Date };

/** The grants and revocations of access to the Collection, the oldest first. */
export async function listAccessEntries(db: Db, auth: AuthContext, collectionId: string): Promise<AccessEntryRow[]> {
  const rows = await db
    .select({
      type: auditEntry.type,
      actorId: auditEntry.actorId,
      subjectId: auditEntry.subjectId,
      createdAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        inArray(auditEntry.type, ["access.granted", "access.revoked"]),
        eq(auditEntry.collectionId, collectionId),
      ),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => {
    // audit_entry_subject_check: an access entry always has its type among these two and a subject.
    if ((row.type !== "access.granted" && row.type !== "access.revoked") || row.subjectId === null) {
      throw new Error("audit_entry has an access entry without its type or subject");
    }
    return { type: row.type, actorId: row.actorId, subjectId: row.subjectId, createdAt: row.createdAt };
  });
}

/**
 * #303: appends one `access.requested` entry per Collection of an admin's request for a person's access to a Room's
 * entry (`roomId`), or (#756) of a person's request for themself to an agent's Collections (`agentId`), keyed by the
 * request's `eventId`; #968, an admin's request for a member who keeps an agent out of the Room names both. The unique
 * key on the workspace, the `eventId` and the Collection refuses a second write of the same request; the caller looks
 * for it first, by `holdAccessRequest`, to answer a resend or refuse a conflict.
 */
export async function insertAccessRequest(
  tx: Tx,
  auth: AuthContext,
  values: {
    eventId: string;
    subjectId: string;
    collectionIds: string[];
    ids: string[];
    createdAt: Date;
    // audit_entry_subject_check: one of them at least.
    roomId?: string | undefined;
    agentId?: string | undefined;
  },
): Promise<void> {
  await tx.insert(auditEntry).values(
    values.collectionIds.map((collectionId, index) => {
      const id = values.ids[index];
      if (!id) throw new Error("an access request has fewer ids than Collections");
      return {
        id,
        workspaceId: auth.workspaceId,
        type: "access.requested",
        actorId: auth.userId,
        roomId: values.roomId,
        agentId: values.agentId,
        collectionId,
        subjectId: values.subjectId,
        eventId: values.eventId,
        createdAt: values.createdAt,
      };
    }),
  );
}

/**
 * #303: the entries of the access request sent with `eventId`, if any: the Room or (#756) the agent, the person and
 * each Collection.
 */
export async function findAccessRequest(
  db: Db | Tx,
  auth: AuthContext,
  eventId: string,
): Promise<Array<{ roomId: string | null; agentId: string | null; subjectId: string; collectionId: string }>> {
  return (await selectAccessRequest(db, auth, eventId)).map(({ actorId: _, ...entry }) => entry);
}

/** The entries of the request with `eventId`, with who asked (#959: a resend is the asker's only). */
async function selectAccessRequest(db: Db | Tx, auth: AuthContext, eventId: string) {
  return db
    .select({
      actorId: auditEntry.actorId,
      roomId: auditEntry.roomId,
      agentId: auditEntry.agentId,
      // audit_entry_subject_check: an access request always has its Collection and subject, and its Room or its agent.
      subjectId: sql<string>`${auditEntry.subjectId}`,
      collectionId: sql<string>`${auditEntry.collectionId}`,
    })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "access.requested"),
        eq(auditEntry.eventId, eventId),
      ),
    )
    .orderBy(asc(auditEntry.collectionId));
}

/**
 * #303: the entries of the request with `eventId`, read under a lock of that `eventId` in the workspace (ADR-0053: an
 * `eventId` is unique in the workspace). The Room's lock does not cover two requests in different Rooms, and the
 * unique key covers only the same Collection: with the lock, the second request waits for the first to commit and
 * finds its entries. It is an advisory lock, taken after the Room's and before anything else, so it stays out of the
 * order of locks of ADR-0026.
 */
export async function holdAccessRequest(tx: Tx, auth: AuthContext, eventId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`access-request:${auth.workspaceId}:${eventId}`}, 0))`,
  );
  return selectAccessRequest(tx, auth, eventId);
}

/**
 * #968: those of `collectionIds` the person was already asked access to, by anyone and for any Room or agent, in a
 * request still open: less than seven days old (#1019), and no `access.revoked` of that person and Collection came
 * at or after it. A grant needs no look:
 * the person who reads a Collection is never asked for it. Read under a lock of the person in the workspace, so two
 * requests for them at once take turns and the second finds the first; an advisory lock, taken after every row lock of
 * the request, out of the order of locks of ADR-0026.
 */
export async function holdOpenAccessRequests(
  tx: Tx,
  auth: AuthContext,
  subjectId: string,
  collectionIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  // Stryker disable next-line StringLiteral: one key for every person only makes more requests take turns.
  const key = `access-subject:${auth.workspaceId}:${subjectId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  const revoked = alias(auditEntry, "revoked");
  const rows = await tx
    .selectDistinct({ collectionId: sql<string>`${auditEntry.collectionId}` })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "access.requested"),
        eq(auditEntry.subjectId, subjectId),
        inArray(auditEntry.collectionId, [...collectionIds]),
        gt(auditEntry.createdAt, new Date(now.getTime() - 7 * 24 * 60 * 60_000)),
        notExists(
          tx
            .select()
            .from(revoked)
            .where(
              and(
                eq(revoked.workspaceId, auditEntry.workspaceId),
                eq(revoked.type, "access.revoked"),
                eq(revoked.subjectId, auditEntry.subjectId),
                eq(revoked.collectionId, auditEntry.collectionId),
                gte(revoked.createdAt, auditEntry.createdAt),
              ),
            ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.collectionId));
}

/**
 * #316: appends the removal of a Connection or of a file by the caller, once: the unique key on the workspace and the
 * removed one leaves a repetition, or a retry after the commit, without a second entry.
 */
export async function insertRemovalEntry(
  db: Db | Tx,
  auth: AuthContext,
  values: { id: string; createdAt: Date } & ({ connectionId: string } | { fileId: string }),
): Promise<void> {
  await db
    .insert(auditEntry)
    .values({
      ...values,
      workspaceId: auth.workspaceId,
      type: "connectionId" in values ? "connection.removed" : "file.removed",
      actorId: auth.userId,
    })
    .onConflictDoNothing();
}

/** #302: how the Output Checker judged a run's posted reply (ADR-0057). */
export type OutputCheckEntry =
  | { type: "output_check.passed" | "output_check.flagged"; score: number; latencyMs: number; reason: null }
  | { type: "output_check.failed"; score: null; latencyMs: number; reason: "timeout" | "error" };

/**
 * Appends the Output Checker's entry for the run, acting for whoever asked for it; false when the run has one already
 * (`audit_entry_workspace_id_run_id_output_check_key`), and nothing is written.
 */
export async function insertOutputCheckEntry(
  db: Db | Tx,
  auth: AuthContext,
  values: OutputCheckEntry & { id: string; roomId: string; runId: string; createdAt: Date },
): Promise<boolean> {
  const inserted = await db
    .insert(auditEntry)
    .values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId })
    .onConflictDoNothing({
      target: [auditEntry.workspaceId, auditEntry.runId],
      where: sql`${auditEntry.type} like 'output_check.%'`,
    })
    .returning({ id: auditEntry.id });
  return inserted.length > 0;
}

/** The Output Checker's entries for the run, the oldest first: one at most. */
export async function listOutputCheckEntries(db: Db, auth: AuthContext, runId: string): Promise<OutputCheckEntry[]> {
  return (await listTimedOutputCheckEntries(db, auth, runId)).map(({ createdAt: _, ...entry }) => entry);
}

/** #311: the Output Checker's entries for the run, as `listOutputCheckEntries`, each with when it was written. */
export async function listTimedOutputCheckEntries(
  db: Db,
  auth: AuthContext,
  runId: string,
): Promise<Array<OutputCheckEntry & { createdAt: Date }>> {
  const rows = await db
    .select({
      type: auditEntry.type,
      score: auditEntry.score,
      latencyMs: auditEntry.latencyMs,
      reason: auditEntry.reason,
      createdAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        like(auditEntry.type, "output_check.%"),
        eq(auditEntry.runId, runId),
      ),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => ({ ...toOutputCheckEntry(row), createdAt: row.createdAt }));
}

/** audit_entry_output_check_check: a verdict has its score, a failure its reason, and both their latency. */
function toOutputCheckEntry(row: {
  type: string;
  score: number | null;
  latencyMs: number | null;
  reason: string | null;
}): OutputCheckEntry {
  const { type, score, latencyMs, reason } = row;
  if (latencyMs === null) throw new Error("audit_entry has an output check without its latency");
  if ((type === "output_check.passed" || type === "output_check.flagged") && score !== null) {
    return { type, score, latencyMs, reason: null };
  }
  if (type === "output_check.failed" && (reason === "timeout" || reason === "error")) {
    return { type, score: null, latencyMs, reason };
  }
  throw new Error("audit_entry has an output check without its score or reason");
}

/** #308: why the gate had a run's reply generated again, or held it back. */
type GateReason = "permissions_changed" | "citation_outside_room";

/** #308: a decision of the Room Output Gate on a run's reply (ADR-0060): ids, a number and a code, never the text. */
export type GateEntry =
  | { type: "gate.released"; redoCount: null; reason: null }
  | { type: "gate.redone"; redoCount: number; reason: GateReason }
  | { type: "gate.held"; redoCount: null; reason: GateReason };

/**
 * Appends the gate's entry for the run, acting for whoever asked for it; false when the run has it already (a release
 * or a hold, once per run; a redo, once per number), and nothing is written.
 */
export async function insertGateEntry(
  db: Db | Tx,
  auth: AuthContext,
  values: GateEntry & { id: string; roomId: string; runId: string; createdAt: Date },
): Promise<boolean> {
  const inserted = await db
    .insert(auditEntry)
    .values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId })
    // Either of the gate's unique keys: audit_entry_workspace_id_run_id_gate_end_key or …_redo_count_gate_redone_key.
    .onConflictDoNothing()
    .returning({ id: auditEntry.id });
  return inserted.length > 0;
}

/** The gate's entries for the run, in the order they happened. */
export async function listGateEntries(db: Db, auth: AuthContext, runId: string): Promise<GateEntry[]> {
  return (await listTimedGateEntries(db, auth, runId)).map(({ createdAt: _, ...entry }) => entry);
}

/** #311: the gate's entries for the run, as `listGateEntries`, each with when it was written. */
export async function listTimedGateEntries(
  db: Db,
  auth: AuthContext,
  runId: string,
): Promise<Array<GateEntry & { createdAt: Date }>> {
  const rows = await db
    .select({
      type: auditEntry.type,
      redoCount: auditEntry.redoCount,
      reason: auditEntry.reason,
      createdAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .where(and(inWorkspace(auditEntry.workspaceId, auth), like(auditEntry.type, "gate.%"), eq(auditEntry.runId, runId)))
    // In the order they happen, also within one instant: the redos by number, then the release or the hold.
    .orderBy(asc(auditEntry.createdAt), sql`${auditEntry.redoCount} asc nulls last`, asc(auditEntry.id));
  return rows.map((row) => ({ ...toGateEntry(row), createdAt: row.createdAt }));
}

const isGateReason = (reason: string | null): reason is GateReason =>
  reason === "permissions_changed" || reason === "citation_outside_room";

/** audit_entry_gate_check: a redo has its number and reason, a hold its reason, a release neither. */
function toGateEntry(row: { type: string; redoCount: number | null; reason: string | null }): GateEntry {
  const { type, redoCount, reason } = row;
  if (type === "gate.released") return { type, redoCount: null, reason: null };
  if (type === "gate.redone" && redoCount !== null && isGateReason(reason)) return { type, redoCount, reason };
  if (type === "gate.held" && isGateReason(reason)) return { type, redoCount: null, reason };
  throw new Error("audit_entry has a decision of the gate without its number or reason");
}

/** #382: what an Owner did to a Tool (E12): ids only, never its address, its token nor its operations' arguments. */
export type ToolEntryType = "tool.created" | "tool.token_replaced" | "tool.retired";

/** Appends the entry of a change to a Tool, by the caller, in the transaction that made it. */
export async function insertToolEntry(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; type: ToolEntryType; toolId: string; createdAt: Date },
): Promise<void> {
  await tx.insert(auditEntry).values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId });
}

const TOOL_ENTRY_TYPES: ToolEntryType[] = ["tool.created", "tool.token_replaced", "tool.retired"];

/** #382: the entries about the Tool, the oldest first, with who acted; #685, without those about personal accounts. */
export async function listToolEntries(
  db: Db,
  auth: AuthContext,
  toolId: string,
): Promise<Array<{ type: ToolEntryType; actorId: string }>> {
  const rows = await db
    .select({ type: auditEntry.type, actorId: auditEntry.actorId })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        inArray(auditEntry.type, TOOL_ENTRY_TYPES),
        eq(auditEntry.toolId, toolId),
      ),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => {
    if (row.type !== "tool.created" && row.type !== "tool.token_replaced" && row.type !== "tool.retired") {
      throw new Error("audit_entry has an entry about a Tool of an unknown type");
    }
    return { type: row.type, actorId: row.actorId };
  });
}

/**
 * #685 (ADR-0078): what happened to a person's own account on a personal Tool. Connected and disconnected by the person
 * themself; withdrawn by the Owner who reconnected the Tool, about the person (`subjectId`) who lost it. Ids only:
 * never the account at the server, its email, its token nor the vault's credential.
 */
export type ToolAccountEntryType = "tool.account_connected" | "tool.account_disconnected" | "tool.account_withdrawn";

const TOOL_ACCOUNT_ENTRY_TYPES: ToolAccountEntryType[] = [
  "tool.account_connected",
  "tool.account_disconnected",
  "tool.account_withdrawn",
];

/**
 * #685: appends the entries about personal accounts on a Tool, by the caller, in the transaction that changed the
 * accounts. A withdrawal names the person whose account it was; the others are the caller's own.
 */
export async function insertToolAccountEntries(
  tx: Tx,
  auth: AuthContext,
  entries: Array<{ id: string; type: ToolAccountEntryType; toolId: string; subjectId: string | null; createdAt: Date }>,
): Promise<void> {
  if (entries.length === 0) return;
  await tx
    .insert(auditEntry)
    .values(entries.map((entry) => ({ ...entry, workspaceId: auth.workspaceId, actorId: auth.userId })));
}

/** #685: the entries about the personal accounts on the Tool, the oldest first. */
export async function listToolAccountEntries(
  db: Db,
  auth: AuthContext,
  toolId: string,
): Promise<Array<{ type: ToolAccountEntryType; actorId: string; subjectId: string | null; createdAt: Date }>> {
  const rows = await db
    .select({
      type: auditEntry.type,
      actorId: auditEntry.actorId,
      subjectId: auditEntry.subjectId,
      createdAt: auditEntry.createdAt,
    })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        inArray(auditEntry.type, TOOL_ACCOUNT_ENTRY_TYPES),
        eq(auditEntry.toolId, toolId),
      ),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => {
    const type = TOOL_ACCOUNT_ENTRY_TYPES.find((known) => known === row.type);
    if (type === undefined) throw new Error("audit_entry has an entry about an account of an unknown type");
    return { type, actorId: row.actorId, subjectId: row.subjectId, createdAt: row.createdAt };
  });
}

/**
 * #386 (E12 of epic #4): a person approved or declined a run's write, in the transaction of the decision's event: the
 * Room, the run and who decided, never the arguments.
 */
export async function insertApprovalEntry(
  tx: Tx,
  auth: AuthContext,
  values: {
    id: string;
    type: "approval.approved" | "approval.declined" | "approval.auto_approved";
    roomId: string;
    runId: string;
    createdAt: Date;
  },
): Promise<void> {
  await tx.insert(auditEntry).values({ ...values, workspaceId: auth.workspaceId, actorId: auth.userId });
}

/** #386: the decisions of the approvals of the run, by who decided, in the order they were taken. */
export async function listApprovalEntries(
  db: Db,
  auth: AuthContext,
  runId: string,
): Promise<
  Array<{
    type: "approval.approved" | "approval.declined" | "approval.auto_approved";
    actorId: string;
    roomId: string | null;
  }>
> {
  const rows = await db
    .select({ type: auditEntry.type, actorId: auditEntry.actorId, roomId: auditEntry.roomId })
    .from(auditEntry)
    .where(
      and(inWorkspace(auditEntry.workspaceId, auth), like(auditEntry.type, "approval.%"), eq(auditEntry.runId, runId)),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
  return rows.map((row) => {
    if (row.type !== "approval.approved" && row.type !== "approval.declined" && row.type !== "approval.auto_approved") {
      throw new Error("audit_entry has a decision of an approval of an unknown type");
    }
    return { type: row.type, actorId: row.actorId, roomId: row.roomId };
  });
}

/**
 * #387 (E12 of epic #4): an active member of the Room stopped a run, or removed it from the queue, in the transaction
 * that recorded it: the Room, the run, who, and the `eventId` of the request, so its resend finds it.
 */
export async function insertRunStopEntry(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; runId: string; eventId: string; createdAt: Date },
): Promise<void> {
  await tx
    .insert(auditEntry)
    .values({ ...values, type: "run.stopped", workspaceId: auth.workspaceId, actorId: auth.userId });
}

/** #387: the stop the request `eventId` recorded, when there is one: its run and who stopped it. */
export async function findRunStopEntry(
  db: Db | Tx,
  auth: AuthContext,
  eventId: string,
): Promise<{ runId: string; actorId: string } | undefined> {
  const [row] = await db
    .select({ runId: auditEntry.runId, actorId: auditEntry.actorId })
    .from(auditEntry)
    .where(
      and(
        inWorkspace(auditEntry.workspaceId, auth),
        eq(auditEntry.type, "run.stopped"),
        eq(auditEntry.eventId, eventId),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  // audit_entry_output_check_check: a stop always has its run.
  if (row.runId === null) throw new Error("audit_entry has a stop without its run");
  return { runId: row.runId, actorId: row.actorId };
}

/** #387: the stops of the run, by who stopped it, in the order they were recorded. */
export async function listRunStopEntries(
  db: Db,
  auth: AuthContext,
  runId: string,
): Promise<Array<{ actorId: string; roomId: string | null }>> {
  return db
    .select({ actorId: auditEntry.actorId, roomId: auditEntry.roomId })
    .from(auditEntry)
    .where(
      and(inWorkspace(auditEntry.workspaceId, auth), eq(auditEntry.type, "run.stopped"), eq(auditEntry.runId, runId)),
    )
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
}

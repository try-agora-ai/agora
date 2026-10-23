import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { coreWriteVersion, documentUpsert } from "../db/schema.ts";

// The only functions that touch `document_upsert`. Each one is limited to the workspace it is given.

export type UpsertRow = typeof documentUpsert.$inferSelect;

/**
 * #288: the version of a write about to go to the Core, higher than any taken before it. Not limited to a workspace: it
 * reads no row, and the Core compares it only with the versions of the same document.
 */
export async function nextCoreVersion(db: Db | Tx): Promise<number> {
  const { rows } = await db.execute<{ version: string }>(
    sql`select nextval(${coreWriteVersion.seqName}::regclass)::text as version`,
  );
  const version = Number(rows[0]?.version);
  // A sequence always answers; a missing or odd value is a bug, not an input to answer.
  if (!Number.isSafeInteger(version)) throw new Error("The write version sequence gave no version");
  return version;
}

export async function insertUpsert(db: Db | Tx, row: typeof documentUpsert.$inferInsert): Promise<void> {
  await db.insert(documentUpsert).values(row);
}

export async function findUpsert(db: Db, workspaceId: string, upsertId: string): Promise<UpsertRow | undefined> {
  const [row] = await db
    .select()
    .from(documentUpsert)
    .where(and(eq(documentUpsert.workspaceId, workspaceId), eq(documentUpsert.id, upsertId)));
  return row;
}

/** The last upsert of a document: what the queue knows of how it reached the Core. */
export async function findLatestUpsertOfDocument(
  db: Db,
  workspaceId: string,
  document: { dataSourceId: string; documentId: string },
): Promise<UpsertRow | undefined> {
  const [row] = await db
    .select()
    .from(documentUpsert)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.dataSourceId, document.dataSourceId),
        eq(documentUpsert.documentId, document.documentId),
      ),
    )
    .orderBy(desc(documentUpsert.createdAt), desc(documentUpsert.id))
    .limit(1);
  return row;
}

/** The attempt now under way, while the upsert is still queued; one already finished keeps its count. */
export async function recordAttempt(db: Db, workspaceId: string, upsertId: string, attempt: number): Promise<void> {
  await db
    .update(documentUpsert)
    .set({ attempts: attempt })
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.id, upsertId),
        eq(documentUpsert.status, "queued"),
      ),
    );
}

/**
 * Moves a queued upsert to its end, once: a second call (an activity retried after it wrote) changes nothing and
 * returns undefined.
 */
export async function finishUpsert(
  db: Db,
  workspaceId: string,
  upsertId: string,
  end:
    | { status: "indexed" | "truncated"; textBytes: number; attempts: number; finishedAt: Date }
    | { status: "failed"; failureCode: string; finishedAt: Date },
): Promise<UpsertRow | undefined> {
  const [row] = await db
    .update(documentUpsert)
    .set(end)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.id, upsertId),
        eq(documentUpsert.status, "queued"),
      ),
    )
    .returning();
  return row;
}

/** #325: Temporal confirmed the upsert's workflow. Only the first confirmation is kept. */
export async function confirmLaunch(db: Db, workspaceId: string, upsertId: string, at: Date): Promise<void> {
  await db
    .update(documentUpsert)
    .set({ launchConfirmedAt: at })
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.id, upsertId),
        isNull(documentUpsert.launchConfirmedAt),
      ),
    );
}

/**
 * #325: takes up to `limit` queued upserts whose launch is unconfirmed and due, and puts each one's next recovery
 * `leaseMs` after `now`, doubled at each recovery up to `maxLeaseMs`. `SKIP LOCKED` hands a row to one replica only;
 * the lease keeps another from taking it again while this one launches it.
 *
 * Across workspaces on purpose: the recovery serves every workspace, and each row taken keeps its own, which is the one
 * its workflow is launched with.
 */
export async function dangerouslyClaimUnconfirmedLaunches(
  db: Db,
  input: { now: Date; limit: number; leaseMs: number; maxLeaseMs: number },
): Promise<Array<{ id: string; workspaceId: string }>> {
  const now = input.now.toISOString();
  // The doublings that reach the ceiling: past them the wait stays at it, and a count that keeps growing never takes the
  // power past what a float8 holds (2^1024), which would fail the whole round, every workspace's rows with it.
  const doublings = Math.max(0, Math.ceil(Math.log2(input.maxLeaseMs / input.leaseMs)));
  const { rows } = await db.execute<{ id: string; workspace_id: string }>(sql`
    update ${documentUpsert}
    set launch_recoveries = launch_recoveries + 1,
        next_recovery_at = ${now}::timestamptz
          + least(
              ${input.leaseMs}::float8 * power(2, least(launch_recoveries, ${doublings}::integer)),
              ${input.maxLeaseMs}::float8
            )
          * interval '1 millisecond'
    where id in (
      select id from ${documentUpsert}
      where status = 'queued' and launch_confirmed_at is null and next_recovery_at <= ${now}::timestamptz
      order by next_recovery_at
      limit ${input.limit}
      for update skip locked
    )
    returning id, workspace_id`);
  return rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id }));
}

/**
 * #325: how many queued upserts have an unconfirmed launch, and when the oldest of them was committed. Across
 * workspaces on purpose: it is a count for the metrics, and it reads no row's content.
 */
export async function dangerouslyCountUnconfirmedLaunches(db: Db): Promise<{ count: number; oldest: Date | null }> {
  const { rows } = await db.execute<{ count: string; oldest_ms: string | null }>(sql`
    select count(*)::text as count, (extract(epoch from min(created_at)) * 1000)::bigint::text as oldest_ms
    from ${documentUpsert}
    where status = 'queued' and launch_confirmed_at is null`);
  const [row] = rows;
  const oldestMs = row?.oldest_ms;
  return { count: Number(row?.count ?? 0), oldest: oldestMs == null ? null : new Date(Number(oldestMs)) };
}

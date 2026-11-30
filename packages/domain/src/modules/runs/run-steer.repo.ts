import { and, asc, eq, inArray, isNotNull, isNull, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { run, runSteer, runWelcome } from "./runs.schema.ts";

/** #1411: the run a welcome mark was written with, the first of its chain of "Try again". */
const welcomed = alias(run, "welcomed");

// ADR-0122: the steers of a run. Every write is a compare-and-set under the Room's lock, which the caller holds.

/** The Room's run of `agentId` a message may steer: working, and nobody stopped it; read under the Room's lock. */
export async function findSteerableRun(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
): Promise<{ id: string } | undefined> {
  const [row] = await tx
    .select({ id: run.id })
    .from(run)
    .where(
      and(
        inWorkspace(run.workspaceId, auth),
        eq(run.roomId, roomId),
        eq(run.agentId, agentId),
        eq(run.status, "working"),
        isNull(run.stoppedBy),
        // #1411 (ADR-0171): a welcome reads no message of the Room: a mention then gets a run of its own.
        notExists(
          tx
            .select({ id: runWelcome.id })
            .from(runWelcome)
            .innerJoin(
              welcomed,
              and(eq(welcomed.workspaceId, runWelcome.workspaceId), eq(welcomed.id, runWelcome.runId)),
            )
            .where(
              and(
                eq(runWelcome.workspaceId, run.workspaceId),
                eq(runWelcome.roomId, run.roomId),
                eq(welcomed.triggerSeq, run.triggerSeq),
                eq(welcomed.agentId, run.agentId),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return row;
}

/** Writes the steer; nothing when the message already steers the run (a resend). */
export async function insertSteer(
  tx: Tx,
  auth: AuthContext,
  values: { id: string; roomId: string; runId: string; messageSeq: number; createdAt: Date },
): Promise<void> {
  await tx
    .insert(runSteer)
    .values({ ...values, workspaceId: auth.workspaceId, requestedBy: auth.userId })
    .onConflictDoNothing({ target: [runSteer.runId, runSteer.messageSeq] });
}

/** The agents a message steered, for its resend: it asks them for no run of its own. */
export async function findSteeredAgentIds(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  messageSeq: number,
): Promise<string[]> {
  const rows = await db
    .select({ agentId: run.agentId })
    .from(runSteer)
    .innerJoin(run, and(eq(run.workspaceId, runSteer.workspaceId), eq(run.id, runSteer.runId)))
    .where(
      and(inWorkspace(runSteer.workspaceId, auth), eq(runSteer.roomId, roomId), eq(runSteer.messageSeq, messageSeq)),
    );
  return rows.map((row) => row.agentId);
}

/** The run's steers not read nor fallen back yet, in the Room's order, with who wrote each. */
export async function findUnreadSteers(
  db: Db | Tx,
  auth: AuthContext,
  runId: string,
): Promise<Array<{ messageSeq: number; requestedBy: string }>> {
  return db
    .select({ messageSeq: runSteer.messageSeq, requestedBy: runSteer.requestedBy })
    .from(runSteer)
    .where(
      and(
        inWorkspace(runSteer.workspaceId, auth),
        eq(runSteer.runId, runId),
        isNull(runSteer.readAt),
        isNull(runSteer.fallbackRunId),
      ),
    )
    .orderBy(asc(runSteer.messageSeq));
}

/** The seqs of the steers the run read, in the Room's order: a generation that starts again reads them again. */
export async function findReadSteerSeqs(db: Db | Tx, auth: AuthContext, runId: string): Promise<number[]> {
  const rows = await db
    .select({ messageSeq: runSteer.messageSeq })
    .from(runSteer)
    .where(and(inWorkspace(runSteer.workspaceId, auth), eq(runSteer.runId, runId), isNotNull(runSteer.readAt)))
    .orderBy(asc(runSteer.messageSeq));
  return rows.map((row) => row.messageSeq);
}

/** Marks `seqs` read by the run; only the ones still unread move. The seqs that moved. */
export async function markSteersRead(
  tx: Tx,
  auth: AuthContext,
  input: { runId: string; seqs: number[]; at: Date },
): Promise<number[]> {
  if (input.seqs.length === 0) return [];
  const rows = await tx
    .update(runSteer)
    .set({ readAt: input.at })
    .where(
      and(
        inWorkspace(runSteer.workspaceId, auth),
        eq(runSteer.runId, input.runId),
        inArray(runSteer.messageSeq, input.seqs),
        isNull(runSteer.readAt),
        isNull(runSteer.fallbackRunId),
      ),
    )
    .returning({ messageSeq: runSteer.messageSeq });
  return rows.map((row) => row.messageSeq).sort((a, b) => a - b);
}

/** Records the run queued for `seqs` the run never read. */
export async function markSteersFallenBack(
  tx: Tx,
  auth: AuthContext,
  input: { runId: string; seqs: number[]; fallbackRunId: string },
): Promise<void> {
  if (input.seqs.length === 0) return;
  await tx
    .update(runSteer)
    .set({ fallbackRunId: input.fallbackRunId })
    .where(
      and(
        inWorkspace(runSteer.workspaceId, auth),
        eq(runSteer.runId, input.runId),
        inArray(runSteer.messageSeq, input.seqs),
        isNull(runSteer.readAt),
        isNull(runSteer.fallbackRunId),
      ),
    );
}

/** The runs queued for the steers `runId` never read, still queued: launched after the commit that ended it. */
export async function findQueuedFallbackRuns(
  db: Db | Tx,
  auth: AuthContext,
  runId: string,
): Promise<Array<{ id: string; roomId: string; agentId: string; requestedBy: string }>> {
  return db
    .selectDistinct({ id: run.id, roomId: run.roomId, agentId: run.agentId, requestedBy: run.requestedBy })
    .from(runSteer)
    .innerJoin(run, and(eq(run.workspaceId, runSteer.workspaceId), eq(run.id, runSteer.fallbackRunId)))
    .where(and(inWorkspace(runSteer.workspaceId, auth), eq(runSteer.runId, runId), eq(run.status, "queued")));
}

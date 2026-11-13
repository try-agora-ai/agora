import { and, desc, eq, ne } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { routine, routineFiring } from "./routines.schema.ts";

export type RoutineTriggerRecord = { type: "schedule"; cron: string; timezone: string } | { type: "webhook" };

export type RoutineRecord = {
  id: string;
  workspaceId: string;
  name: string;
  agentId: string;
  roomId: string;
  instructions: string;
  trigger: RoutineTriggerRecord;
  status: "active" | "paused";
  pausedReason: "manual" | "failing" | null;
  createdBy: string;
  createdAt: Date;
  /** When a person last resumed it; its failures in a row count from then on. */
  resumedAt: Date | null;
};

export type FiringTrigger = "schedule" | "webhook" | "manual";

export type FiringRecord = {
  id: string;
  routineId: string;
  trigger: FiringTrigger;
  status: "requested" | "refused";
  reason: string | null;
  roomSeq: number | null;
  createdAt: Date;
};

type RoutineRow = typeof routine.$inferSelect;
type FiringRow = typeof routineFiring.$inferSelect;

function toRecord(row: RoutineRow): RoutineRecord {
  // The check constraints allow only these values; a deleted Routine never leaves this file.
  const trigger: RoutineTriggerRecord =
    row.triggerType === "schedule"
      ? { type: "schedule", cron: row.cron ?? "", timezone: row.timezone ?? "UTC" }
      : { type: "webhook" };
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    agentId: row.agentId,
    roomId: row.roomId,
    instructions: row.instructions,
    trigger,
    status: row.status === "paused" ? "paused" : "active",
    pausedReason: row.pausedReason === "manual" || row.pausedReason === "failing" ? row.pausedReason : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    resumedAt: row.resumedAt,
  };
}

function toFiring(row: FiringRow): FiringRecord {
  return {
    id: row.id,
    routineId: row.routineId,
    trigger: row.trigger === "schedule" || row.trigger === "webhook" ? row.trigger : "manual",
    status: row.status === "requested" ? "requested" : "refused",
    reason: row.reason,
    roomSeq: row.roomSeq,
    createdAt: row.createdAt,
  };
}

const live = (auth: WorkspaceScope) => and(inWorkspace(routine.workspaceId, auth), ne(routine.status, "deleted"));

export async function insertRoutine(
  db: Db | Tx,
  auth: WorkspaceScope & { userId: string },
  values: {
    id: string;
    name: string;
    agentId: string;
    roomId: string;
    instructions: string;
    trigger: RoutineTriggerRecord;
    webhookTokenHash: string | null;
    now: Date;
  },
): Promise<RoutineRecord> {
  const [row] = await db
    .insert(routine)
    .values({
      id: values.id,
      workspaceId: auth.workspaceId,
      name: values.name,
      agentId: values.agentId,
      roomId: values.roomId,
      instructions: values.instructions,
      triggerType: values.trigger.type,
      cron: values.trigger.type === "schedule" ? values.trigger.cron : null,
      timezone: values.trigger.type === "schedule" ? values.trigger.timezone : null,
      webhookTokenHash: values.webhookTokenHash,
      status: "active",
      createdBy: auth.userId,
      createdAt: values.now,
      updatedAt: values.now,
    })
    .returning();
  if (!row) throw new Error("insert into routine returned no row");
  return toRecord(row);
}

/** The Routine, not deleted, in the caller's workspace. */
export async function findRoutine(
  db: Db | Tx,
  auth: WorkspaceScope,
  routineId: string,
): Promise<RoutineRecord | undefined> {
  const [row] = await db
    .select()
    .from(routine)
    .where(and(live(auth), eq(routine.id, routineId)));
  return row && toRecord(row);
}

/** The Routines of the workspace, newest first; only `createdBy`'s when given, only `agentId`'s when given. */
export async function listRoutineRecords(
  db: Db | Tx,
  auth: WorkspaceScope,
  filter: { createdBy?: string | undefined; agentId?: string | undefined },
): Promise<RoutineRecord[]> {
  const rows = await db
    .select()
    .from(routine)
    .where(
      and(
        live(auth),
        filter.createdBy === undefined ? undefined : eq(routine.createdBy, filter.createdBy),
        filter.agentId === undefined ? undefined : eq(routine.agentId, filter.agentId),
      ),
    )
    .orderBy(desc(routine.createdAt), desc(routine.id));
  return rows.map(toRecord);
}

/** Changes the Routine, not deleted; none when it is not there any longer. */
export async function updateRoutine(
  db: Db | Tx,
  auth: WorkspaceScope,
  routineId: string,
  patch: Partial<{
    name: string;
    instructions: string;
    cron: string;
    timezone: string;
    webhookTokenHash: string;
    status: "active" | "paused" | "deleted";
    pausedReason: "manual" | "failing" | null;
    deletedAt: Date;
    resumedAt: Date;
  }> & { now: Date },
): Promise<RoutineRecord | undefined> {
  const { now, ...changes } = patch;
  const [row] = await db
    .update(routine)
    .set({ ...changes, updatedAt: now })
    .where(and(live(auth), eq(routine.id, routineId)))
    .returning();
  return row && toRecord(row);
}

/**
 * ADR-0117: the Routine whose webhook token hashes to `tokenHash`, in any workspace. Dangerous by design: a webhook
 * call carries no session, and the token is what says which workspace it is for; only the receiver calls this.
 */
export async function dangerouslyFindRoutineByTokenHash(
  db: Db | Tx,
  tokenHash: string,
): Promise<{ id: string; workspaceId: string } | undefined> {
  const [row] = await db
    .select({ id: routine.id, workspaceId: routine.workspaceId })
    .from(routine)
    .where(and(eq(routine.webhookTokenHash, tokenHash), ne(routine.status, "deleted")));
  return row;
}

/**
 * ADR-0117: every Routine on a schedule that is not deleted, in every workspace, for the Run Worker's sweep that puts
 * each schedule back as the Postgres says. Dangerous by design: the sweep acts for no one.
 */
export async function dangerouslyListScheduledRoutines(db: Db | Tx): Promise<RoutineRecord[]> {
  const rows = await db
    .select()
    .from(routine)
    .where(and(eq(routine.triggerType, "schedule"), ne(routine.status, "deleted")));
  return rows.map(toRecord);
}

/** Writes a firing; one with the same `dedupeKey` already written wins, and this answers it instead. */
export async function insertFiring(
  db: Db | Tx,
  auth: WorkspaceScope,
  values: {
    id: string;
    routineId: string;
    trigger: FiringTrigger;
    dedupeKey: string;
    status: "requested" | "refused";
    reason: string | null;
    roomSeq: number | null;
    firedBy: string | null;
    now: Date;
  },
): Promise<{ firing: FiringRecord; duplicate: boolean }> {
  const [row] = await db
    .insert(routineFiring)
    .values({
      id: values.id,
      workspaceId: auth.workspaceId,
      routineId: values.routineId,
      trigger: values.trigger,
      dedupeKey: values.dedupeKey,
      status: values.status,
      reason: values.reason,
      roomSeq: values.roomSeq,
      firedBy: values.firedBy,
      createdAt: values.now,
    })
    .onConflictDoNothing({ target: [routineFiring.routineId, routineFiring.dedupeKey] })
    .returning();
  if (row) return { firing: toFiring(row), duplicate: false };
  const existing = await findFiringByKey(db, auth, values.routineId, values.dedupeKey);
  if (!existing) throw new Error("routine_firing conflicted on a key it does not have");
  return { firing: existing, duplicate: true };
}

export async function findFiringByKey(
  db: Db | Tx,
  auth: WorkspaceScope,
  routineId: string,
  dedupeKey: string,
): Promise<FiringRecord | undefined> {
  const [row] = await db
    .select()
    .from(routineFiring)
    .where(
      and(
        inWorkspace(routineFiring.workspaceId, auth),
        eq(routineFiring.routineId, routineId),
        eq(routineFiring.dedupeKey, dedupeKey),
      ),
    );
  return row && toFiring(row);
}

/** The Routine's last `limit` firings, newest first. */
export async function listFiringRecords(
  db: Db | Tx,
  auth: WorkspaceScope,
  routineId: string,
  limit: number,
): Promise<FiringRecord[]> {
  const rows = await db
    .select()
    .from(routineFiring)
    .where(and(inWorkspace(routineFiring.workspaceId, auth), eq(routineFiring.routineId, routineId)))
    .orderBy(desc(routineFiring.createdAt), desc(routineFiring.id))
    .limit(limit);
  return rows.map(toFiring);
}

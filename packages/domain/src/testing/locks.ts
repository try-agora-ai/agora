import { expect } from "vitest";
import { testWorker } from "./worker.ts";

/** How many transactions of this worker's database Postgres shows waiting on a lock. */
export async function lockWaiters(): Promise<number> {
  // Through the pool: inside a transaction pg_stat_activity is a snapshot that never changes.
  const { rows } = await testWorker().db.$client.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0]?.n ?? 0;
}

/**
 * Starts `operation` and returns once it either finished or Postgres shows it waiting, as the `waiters`-th
 * transaction waiting on a lock; its promise comes back wrapped, still pending. It is the barrier of the race
 * tests: what comes next starts with this operation already past everything it reads before the lock it waits on.
 */
export async function startAndWait<T>(waiters: number, operation: () => Promise<T>): Promise<{ pending: Promise<T> }> {
  let done = false;
  const pending = operation().finally(() => {
    done = true;
  });
  // Observed, not awaited here: a rejection reaches whoever awaits `pending`.
  pending.catch(() => undefined);
  await expect.poll(async () => done || (await lockWaiters()) >= waiters, { timeout: 5_000, interval: 10 }).toBe(true);
  // Wrapped: an async function returning the promise itself would wait for the operation to finish.
  return { pending };
}

/**
 * Runs `race` while a test connection holds `FOR UPDATE` on the Room's row, and lets it go when `race` returns:
 * the operations `race` starts meet at that row instead of by luck of the scheduler. `race` returns the pending
 * operations, not their results, so they finish after the row is let go.
 */
export async function holdingRoom<T>(roomId: string, race: () => Promise<T>): Promise<T> {
  return holdingRow("select id from room where id = $1 for update", roomId, race);
}

/**
 * The same as `holdingRoom`, on the workspace's row, with the lock every change to its people takes first
 * (ADR-0026, order of locks). Postgres hands the row to the operations waiting for it in the order they arrived.
 */
export async function holdingWorkspace<T>(workspaceId: string, race: () => Promise<T>): Promise<T> {
  return holdingRow("select id from workspace where id = $1 for no key update", workspaceId, race);
}

/**
 * The same as `holdingRoom`, on a person's workspace row: a write that points to them (an audit entry about them)
 * waits at its foreign key, after everything it reads without a lock.
 */
export async function holdingPerson<T>(auth: { workspaceId: string; userId: string }, race: () => Promise<T>) {
  return holdingRow(
    "select user_id from workspace_member where workspace_id = $1 and user_id = $2 for update",
    [auth.workspaceId, auth.userId],
    race,
  );
}

/**
 * The same as `holdingRoom`, on a Collection's row, with the lock a change of its items takes (#308): a post reading the
 * Room's slices queues behind that change.
 */
export async function holdingCollection<T>(collectionId: string, race: () => Promise<T>): Promise<T> {
  return holdingRow("select id from collection where id = $1 for update", collectionId, race);
}

/**
 * #1405: the same as `holdingRoom`, on an agent's row, with the lock a change of its version takes: what waits for it
 * after taking a Tool's row keeps that Tool's row meanwhile.
 */
export async function holdingAgent<T>(agentId: string, race: () => Promise<T>): Promise<T> {
  return holdingRow("select id from agent where id = $1 for update", agentId, race);
}

/**
 * ADR-0168: the same as `holdingRoom`, on an agent's level on a Tool, with the lock a change of the level takes: the
 * execution of a write the level approved waits there, after it took the operation's row.
 */
export async function holdingAgentToolAccess<T>(
  input: { agentId: string; toolId: string },
  race: () => Promise<T>,
): Promise<T> {
  return holdingRow(
    "select id from agent_tool_access where agent_id = $1 and tool_id = $2 for update",
    [input.agentId, input.toolId],
    race,
  );
}

async function holdingRow<T>(lockSql: string, params: string | string[], race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query(lockSql, Array.isArray(params) ? params : [params]);
    let raced: T;
    try {
      raced = await race();
    } catch (error) {
      await holder.query("rollback");
      throw error;
    }
    await holder.query("commit");
    return raced;
  } finally {
    holder.release();
  }
}

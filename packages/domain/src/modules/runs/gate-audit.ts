import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { type GateEntry, insertGateEntry } from "../rooms/index.ts";
import type { RunRecord } from "./runs.repo.ts";

/**
 * #308, ADR-0060: a decision of the Room Output Gate on the run's reply goes to the log of audit, with the run and its
 * Room, acting for whoever asked for it, in `db`: the transaction of the post or of the run's end, when there is one.
 * False when the run had it already, and nothing was written. Never the reply's text (ADR-0014).
 */
export function recordGateDecision(
  db: Db | Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  run: Pick<RunRecord, "id" | "roomId">,
  entry: GateEntry,
): Promise<boolean> {
  const now = deps.clock.now();
  return insertGateEntry(db, auth, { ...entry, id: uuidv7(now), roomId: run.roomId, runId: run.id, createdAt: now });
}

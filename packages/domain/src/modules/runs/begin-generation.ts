import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPermissionsVersion } from "../rooms/index.ts";
import type { RedoReason } from "./check-before-post.ts";
import { recordGateDecision } from "./gate-audit.ts";
import { findRun, recordPermissionsVersion } from "./runs.repo.ts";

/**
 * #305, G0: a generation of the run's reply begins. The version of the Room's permissions is read from the Postgres
 * (ADR-0053: no cache) and recorded on the run, the one its post compares with the Room's under the lock (G5). A
 * Postgres that does not answer throws: the generation does not begin without it (it fails closed).
 *
 * #308: `redo`, when the gate refused the generation before this one and the workflow generates the reply again: the
 * redo goes to the log of audit as `gate.redone`, with its number, from 1, and why. Here and not at the refusal: a
 * refused post writes nothing (ADR-0056), and its refusal is a redo only while the run has redos left; the last one
 * ends the run held (ADR-0060). Once per number, whoever repeats it.
 */
export async function beginGeneration(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  input: { runId: string; redo?: { count: number; reason: RedoReason } | undefined },
): Promise<Result<{ permissionsVersion: number }, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  if (input.redo) {
    const { count, reason } = input.redo;
    await recordGateDecision(deps.db, deps, auth, run, { type: "gate.redone", redoCount: count, reason });
  }
  const permissionsVersion = await findPermissionsVersion(deps.db, auth, run.roomId);
  // The run points at its Room by a foreign key in the same workspace, and Rooms are never deleted (ADR-0024).
  if (permissionsVersion === undefined) throw new Error("The Room of a run was not found");
  if (!(await recordPermissionsVersion(deps.db, auth, { runId: run.id, permissionsVersion }))) {
    return err({ code: "run_not_found" });
  }
  return ok({ permissionsVersion });
}

import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPermissionsVersion } from "../rooms/index.ts";
import { findRun, recordPermissionsVersion } from "./runs.repo.ts";

/**
 * #305, G0: a generation of the run's reply begins. The version of the Room's permissions is read from the Postgres
 * (ADR-0053: no cache) and recorded on the run, the one its post compares with the Room's under the lock (G5). A
 * Postgres that does not answer throws: the generation does not begin without it (it fails closed).
 */
export async function beginGeneration(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string },
): Promise<Result<{ permissionsVersion: number }, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const permissionsVersion = await findPermissionsVersion(deps.db, auth, run.roomId);
  // The run points at its Room by a foreign key in the same workspace, and Rooms are never deleted (ADR-0024).
  if (permissionsVersion === undefined) throw new Error("The Room of a run was not found");
  if (!(await recordPermissionsVersion(deps.db, auth, { runId: run.id, permissionsVersion }))) {
    return err({ code: "run_not_found" });
  }
  return ok({ permissionsVersion });
}

import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canSeeRuns } from "../policy/index.ts";
import {
  type GateEntry,
  listTimedGateEntries,
  listTimedOutputCheckEntries,
  type OutputCheckEntry,
} from "../rooms/index.ts";
import { type WorkspaceRun, withRequesters } from "./workspace-run.ts";
import { findWorkspaceRun } from "./workspace-runs.repo.ts";

/** #311: a run of the Owner's Runs with every decision of the gate, in order, and the checker's verdict, timed. */
export type WorkspaceRunDetail = {
  run: WorkspaceRun;
  gate: Array<GateEntry & { createdAt: Date }>;
  checker: (OutputCheckEntry & { createdAt: Date }) | null;
};

/**
 * #311: the detail of a run in Manage → Runs (epic #3, P11): the run as the list shows it, the gate's decisions in the
 * order they were taken and the Output Checker's verdict, from the log of audit; only ids, codes, times and scores,
 * never the text of the request or of the reply. Only an Owner sees it; anyone else, and an Owner of another
 * workspace, finds no run, as for one that does not exist.
 */
export async function getWorkspaceRun(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string },
): Promise<Result<WorkspaceRunDetail, { code: "run_not_found" }>> {
  if (!canSeeRuns(auth)) return err({ code: "run_not_found" });
  const row = await findWorkspaceRun(deps.db, auth, input.runId);
  if (!row) return err({ code: "run_not_found" });
  const [run] = await withRequesters(deps, auth, [row]);
  if (!run) throw new Error("A run lost its requester's name");
  const gate = await listTimedGateEntries(deps.db, auth, row.id);
  // One verdict per run at most (audit_entry_workspace_id_run_id_output_check_key).
  const [checker = null] = await listTimedOutputCheckEntries(deps.db, auth, row.id);
  return ok({ run, gate, checker });
}

import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { listOutputCheckEntries, type OutputCheckEntry } from "../rooms/index.ts";

/** #302: what the Output Checker recorded about the run's posted reply, in the caller's workspace (ADR-0057). */
export function listOutputChecks(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string },
): Promise<OutputCheckEntry[]> {
  return listOutputCheckEntries(deps.db, auth, input.runId);
}

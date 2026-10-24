import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { type GateEntry, listGateEntries } from "../rooms/index.ts";

/** #308: what the Room Output Gate decided about the run's reply, in the caller's workspace (ADR-0060). */
export function listGateDecisions(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string },
): Promise<GateEntry[]> {
  return listGateEntries(deps.db, auth, input.runId);
}

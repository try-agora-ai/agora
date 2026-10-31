import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { insertToolCall, type ToolCallRecord } from "./runs.repo.ts";

/**
 * #667: records a tool call of a run once it ended, for the steps of its reply: the kind, the Tool and its operation
 * (configuration of the workspace) and how it ended. Never an argument nor anything of the result (ADR-0014).
 */
export async function recordToolCall(deps: Pick<Deps, "db" | "clock">, auth: AuthContext, call: ToolCallRecord) {
  const at = deps.clock.now();
  await insertToolCall(deps.db, auth, { ...call, id: uuidv7(at), at });
}

import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Result } from "../../platform/result.ts";
import { type Ended, endRunWithoutReply } from "./end-run-without-reply.ts";
import { postRunReply } from "./post-run-reply.ts";

/**
 * #37: the run's workflow was cancelled while it worked. The text the agent had written enters the Room once,
 * followed by the fixed notice, and the run ends cancelled with `partial_posted`; with no text, nothing is posted, no
 * empty message, and the run ends cancelled with `nothing_posted`, which the Room shows as a line until someone
 * dismisses it. Repeating it answers how the run ended. A run that finished another way first stays as it ended.
 */
export function endCancelledRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; text: string },
): Promise<Result<Ended, { code: "run_not_found" } | { code: "run_not_in_state" }>> {
  if (input.text.trim() === "")
    return endRunWithoutReply(deps, auth, { runId: input.runId, outcome: "nothing_posted" });
  return postRunReply(deps, auth, { runId: input.runId, text: input.text, cancelled: true });
}

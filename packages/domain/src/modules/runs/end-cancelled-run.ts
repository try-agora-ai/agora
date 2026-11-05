import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, type Result } from "../../platform/result.ts";
import { type Ended, endRunWithoutReply } from "./end-run-without-reply.ts";
import { clearPersonalRunReplies } from "./personal-run-replies.ts";
import { postRunReply } from "./post-run-reply.ts";

/**
 * #37: the run's workflow was cancelled while it worked. The text the agent had written enters the Room once,
 * followed by the fixed notice, and the run ends cancelled with `partial_posted`; with no text, nothing is posted, no
 * empty message, and the run ends cancelled with `nothing_posted`, which the Room shows as a line until someone
 * dismisses it. Repeating it answers how the run ended. A run that finished another way first stays as it ended.
 * #305: text written before the Room's permissions changed is not posted either: the run ends with `nothing_posted`;
 * #308: nor text citing a document outside the Room's slices now.
 * `permissionsVersion` is the one the generation that wrote it began with (G0); without it, the run's.
 */
export async function endCancelledRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; text: string; permissionsVersion?: number; replyId?: string },
): Promise<Result<Ended, { code: "run_not_found" } | { code: "run_not_in_state" }>> {
  if (input.text.trim() === "") {
    const ended = await endRunWithoutReply(deps, auth, { runId: input.runId, outcome: "nothing_posted" });
    if (ended.ok && input.replyId !== undefined) await clearPersonalRunReplies(deps, auth, input.runId);
    return ended;
  }
  const posted = await postRunReply(deps, auth, { ...input, cancelled: true });
  if (posted.ok) return posted;
  const { error } = posted;
  // #305: the text was written with permissions the Room no longer has, and a cancelled run is not generated again;
  // #308: nor when it cites a document the Room no longer reaches.
  if (error.code === "permissions_changed" || error.code === "citation_outside_room") {
    return endRunWithoutReply(deps, auth, { runId: input.runId, outcome: "nothing_posted", heldBy: error.code });
  }
  return err(error);
}

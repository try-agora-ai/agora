import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findLastAgentMessageText } from "../rooms/index.ts";
import type { RunRecord } from "./runs.repo.ts";
import { findOpenRuns, findRunWelcome } from "./runs.repo.ts";

/** #876: the model chooses social closure; question and approval waits must remain explicit. */
export async function reactionForReply(db: Db | Tx, auth: AuthContext, run: RunRecord, text: string) {
  const emoji = text.trim();
  if (emoji !== "👍" && emoji !== "🙏" && emoji !== "🎉" && emoji !== "👋") return undefined;
  // #1411 (ADR-0171): a welcome answers no message; its text is posted as written.
  if ((await findRunWelcome(db, auth, run.retryOf ?? run.id)) !== undefined) return undefined;
  if ((await findOpenRuns(db, auth, run.roomId)).some((other) => other.status === "awaiting_approval"))
    return undefined;
  // ADR-0097: the previous run may ask its question after this run's pending trigger was written.
  const previous = await findLastAgentMessageText(db, auth, {
    roomId: run.roomId,
    agentId: run.agentId,
  });
  if (previous?.includes("?")) return undefined;
  return emoji;
}

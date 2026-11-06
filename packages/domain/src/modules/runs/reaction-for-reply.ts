import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { listMessagesUpTo } from "../rooms/index.ts";
import type { RunRecord } from "./runs.repo.ts";
import { findOpenRuns } from "./runs.repo.ts";

/** #876: the model chooses social closure; question and approval waits must remain explicit. */
export async function reactionForReply(db: Db | Tx, auth: AuthContext, run: RunRecord, text: string) {
  const emoji = text.trim();
  if (emoji !== "👍" && emoji !== "🙏" && emoji !== "🎉" && emoji !== "👋") return undefined;
  if ((await findOpenRuns(db, auth, run.roomId)).some((other) => other.status === "awaiting_approval"))
    return undefined;
  const messages = await listMessagesUpTo(db, auth, {
    roomId: run.roomId,
    upTo: run.triggerSeq - 1,
    after: 0,
    limit: 1000,
  });
  const previous = messages.find((message) => message.author.type === "agent" && message.author.id === run.agentId);
  if (previous?.text.includes("?")) return undefined;
  return emoji;
}

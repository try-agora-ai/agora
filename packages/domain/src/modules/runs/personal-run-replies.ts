import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { findAgentRecord } from "../agents/index.ts";
import { clearConversationReplyBuffers, conversationReplyBufferPrefix, requireRoomAccess } from "../rooms/index.ts";
import { runMayAnswer } from "./run-access.ts";
import { findRun } from "./runs.repo.ts";

// ADR-0094: personal replies cross activity boundaries by id and leave the buffer after post or deletion.
// Seven days cover interrupted workers and retried posts; a missing buffer fails closed, never posts an empty reply.
const REPLY_TTL_SECONDS = 7 * 24 * 60 * 60;
const keyOf = (auth: AuthContext, run: { roomId: string; id: string }, replyId: string) =>
  `${conversationReplyBufferPrefix(auth, run.roomId)}${run.id}:${replyId}`;

export async function storePersonalRunReply(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; text: string },
): Promise<string | undefined> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) throw new Error("The run was not found");
  // Classification must survive deletion/removal while the model runs: an access refusal must never send text to history.
  const identity = await findAgentRecord(deps.db, auth, run.agentId);
  if (identity?.origin !== "agora") return undefined;
  const replyId = uuidv7(deps.clock.now());
  await deps.redis.putExpiring(keyOf(auth, run, replyId), input.text, REPLY_TTL_SECONDS);
  // ADR-0094: deletion before the SET is caught here; deletion after this read clears the already-existing key.
  const access = await requireRoomAccess(deps, auth, run.roomId);
  const current = await findRun(deps.db, auth, run.id);
  if (!access.ok || current?.outcome !== null) await clearConversationReplyBuffers(deps, auth, run.roomId, run.id);
  return replyId;
}

export async function readPersonalRunReply(
  deps: Pick<Deps, "db" | "redis" | "logger">,
  auth: AuthContext,
  input: { runId: string; replyId: string },
): Promise<string> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) throw new Error("The run was not found");
  const text = await deps.redis.get(keyOf(auth, run, input.replyId));
  if (text === null) {
    if (run.status !== "queued" && run.status !== "working" && run.status !== "awaiting_approval") return "";
    if (!(await runMayAnswer(deps, auth, run)).ok) return "";
    throw new Error("The personal run's reply buffer is unavailable");
  }
  return text;
}

/** ADR-0094: after a terminal post, including orphaned buffers left by a model activity's earlier attempts. */
export async function clearPersonalRunReplies(deps: Pick<Deps, "db" | "redis">, auth: AuthContext, runId: string) {
  const run = await findRun(deps.db, auth, runId);
  if (run) await clearConversationReplyBuffers(deps, auth, run.roomId, run.id);
}

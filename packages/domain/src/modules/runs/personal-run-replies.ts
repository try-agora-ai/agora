import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { findAgentRecord } from "../agents/index.ts";
import { findRun } from "./runs.repo.ts";

// ADR-0086: private replies cross activity boundaries by id, as editor drafts do (ADR-0084).
// Seven days cover interrupted workers and retried posts; a missing buffer fails closed, never posts an empty reply.
const REPLY_TTL_SECONDS = 7 * 24 * 60 * 60;
const keyOf = (auth: AuthContext, runId: string, replyId: string) =>
  `personal-run-reply:${auth.workspaceId}:${auth.userId}:${runId}:${replyId}`;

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
  await deps.redis.putExpiring(keyOf(auth, run.id, replyId), input.text, REPLY_TTL_SECONDS);
  return replyId;
}

export async function readPersonalRunReply(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  input: { runId: string; replyId: string },
): Promise<string> {
  const text = await deps.redis.get(keyOf(auth, input.runId, input.replyId));
  if (text === null) throw new Error("The personal run's reply buffer is unavailable");
  return text;
}

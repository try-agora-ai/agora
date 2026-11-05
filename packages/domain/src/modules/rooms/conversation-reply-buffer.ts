import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

/** ADR-0094: the conversation's namespace lets deletion reach buffers whose activity never returned its id. */
export const conversationReplyBufferPrefix = (auth: AuthContext, roomId: string) =>
  `personal-run-reply:${auth.workspaceId}:${auth.userId}:${roomId}:`;

export async function clearConversationReplyBuffers(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  roomId: string,
  runId?: string,
): Promise<void> {
  await deps.redis.deleteByPrefix(
    `${conversationReplyBufferPrefix(auth, roomId)}${runId === undefined ? "" : `${runId}:`}`,
  );
}

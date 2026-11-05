import type { RunRequest } from "@agora/contracts";
import type { RetrievedSource } from "@agora/domain";

/** ADR-0094: only personal replies add a reference; shared runs keep their existing serialized shape. */
export function replyForPost(
  reply: { text: string; sources?: RetrievedSource[]; replyId?: string },
  permissionsVersion: number,
) {
  return {
    text: reply.text,
    sources: reply.sources ?? [],
    permissionsVersion,
    ...(reply.replyId !== undefined && { replyId: reply.replyId }),
  };
}

/** Keep the argument count of activities already scheduled before ADR-0094, including runs before G0. */
export function cancelledReplyArgs(
  request: RunRequest,
  text: string,
  permissionsVersion: number | undefined,
  replyId: string | undefined,
): [RunRequest, string] | [RunRequest, string, number] | [RunRequest, string, number, string] {
  if (permissionsVersion === undefined) return [request, text];
  return replyId === undefined ? [request, text, permissionsVersion] : [request, text, permissionsVersion, replyId];
}

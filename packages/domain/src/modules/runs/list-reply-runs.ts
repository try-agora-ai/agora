import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { namesOfToolsInRoom } from "../library/index.ts";
import { canSeeRuns } from "../policy/index.ts";
import { findEventsBySeqs, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { findPostedRuns, listToolCalls } from "./runs.repo.ts";

/** #666: the run behind an agent's reply, as the header of the reply shows it. */
type ReplyRun = {
  seq: number;
  runId: string;
  /** From when it was asked for to its end, as Manage → Runs counts it; `null` for a run that never recorded its end. */
  durationMs: number | null;
  steps: number;
  /** Whether the reader may open the run in Manage → Runs. */
  canSeeRun: boolean;
  /**
   * #667: the run's tool calls, in order: its searches, its waits and the operations of the Tools the Room may name
   * (`namesOfToolsInRoom`). Never what was asked nor what came back.
   */
  toolCalls: Array<{
    kind: "search" | "operation" | "wait";
    toolName: string | null;
    operation: string | null;
    outcome: string;
  }>;
};

/**
 * #666: for the agents' replies among `seqs`, the run that posted each, for whoever reads the Room; anyone else gets
 * `room_not_found`. Only how long it took and how many steps: never why a run failed (ADR-0040), what it cost, nor what
 * a Tool answered. A reply is tied to its run by its agent and the message it answers (`replyToSeq`, the run's
 * `triggerSeq`); a seq that is not an agent's reply is left out.
 */
export async function listReplyRuns(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; seqs: number[] },
): Promise<Result<ReplyRun[], RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const replies = (await findEventsBySeqs(deps.db, auth, input.roomId, input.seqs)).flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" && event.payload.replyToSeq !== undefined
      ? [{ seq: event.seq, agentId: event.author.id, triggerSeq: event.payload.replyToSeq }]
      : [],
  );
  const runs = await findPostedRuns(deps.db, auth, input.roomId, replies);
  const canSeeRun = canSeeRuns(auth, access.value);
  const calls = await listToolCalls(
    deps.db,
    auth,
    runs.map((each) => each.id),
  );
  const toolNames = await namesOfToolsInRoom(deps.db, auth, input.roomId, [
    ...new Set(calls.flatMap((call) => (call.toolId === null ? [] : [call.toolId]))),
  ]);
  return ok(
    replies.flatMap((reply) => {
      // The newest run that posted for this agent and message: the one whose reply this is.
      const posted = runs.find((each) => each.agentId === reply.agentId && each.triggerSeq === reply.triggerSeq);
      if (!posted) return [];
      return [
        {
          seq: reply.seq,
          runId: posted.id,
          durationMs: posted.finishedAt === null ? null : posted.finishedAt.getTime() - posted.createdAt.getTime(),
          steps: posted.steps,
          canSeeRun,
          toolCalls: calls
            .filter((call) => call.runId === posted.id)
            .flatMap(({ kind, toolId, operation, outcome }): ReplyRun["toolCalls"] => {
              if (toolId === null) return [{ kind, toolName: null, operation, outcome }];
              const toolName = toolNames.get(toolId);
              return toolName === undefined ? [] : [{ kind, toolName, operation, outcome }];
            }),
        },
      ];
    }),
  );
}

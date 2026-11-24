import { type Deps, takeChatTurn } from "@agora/domain";
import { currentAttempt } from "./attempt.ts";
import type { ActivityDeps } from "./index.ts";

/** #1328: the turn of a Room's agents after a person's message that @mentions none; ids in, ids out (ADR-0014). */
export type ChatTurnActivities = {
  takeChatTurn(input: { workspaceId: string; roomId: string; seq: number }): ReturnType<typeof takeChatTurn>;
};

export function createChatTurnActivities(
  deps: Pick<ActivityDeps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "turnJudge" | "billing"> &
    Pick<Deps, "agentRequestCaps">,
): ChatTurnActivities {
  // #1338: the step's attempt keys the judge's usage event.
  return { takeChatTurn: (input) => takeChatTurn(deps, { ...input, attempt: currentAttempt() }) };
}

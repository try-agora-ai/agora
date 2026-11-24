import { type Deps, takeChatTurn } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** #1328: the turn of a Room's agents after a person's message that @mentions none; ids in, ids out (ADR-0014). */
export type ChatTurnActivities = {
  takeChatTurn(input: { workspaceId: string; roomId: string; seq: number }): ReturnType<typeof takeChatTurn>;
};

export function createChatTurnActivities(
  deps: Pick<ActivityDeps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "turnJudge"> &
    Pick<Deps, "agentRequestCaps">,
): ChatTurnActivities {
  return { takeChatTurn: (input) => takeChatTurn(deps, input) };
}

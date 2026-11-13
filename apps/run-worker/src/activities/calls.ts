import type { CallSessionStart } from "@agora/contracts";
import { type CallTurn, speakCallReply, takeCallTurn } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/**
 * #1043: the steps of a call's workflow. Each reads the call from the Postgres by its id: the call's text never goes
 * into the workflow's history (ADR-0014), only ids, seqs and what to do next.
 */
type CallActivities = {
  takeCallTurn(input: CallSessionStart & { seq: number | null; mayStart: boolean }): Promise<CallTurn>;
  speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string }): ReturnType<typeof speakCallReply>;
};

export function createCallActivities(
  deps: Pick<ActivityDeps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls">,
): CallActivities {
  return {
    async takeCallTurn(input: CallSessionStart & { seq: number | null; mayStart: boolean }): Promise<CallTurn> {
      return takeCallTurn(deps, input);
    },
    async speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string }) {
      return speakCallReply(deps, input);
    },
  };
}

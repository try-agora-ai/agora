import type { CallSessionStart } from "@agora/contracts";
import {
  abandonUnjoinedBots,
  type CallTurn,
  reconcileCall,
  speakCallReply,
  takeCallTurn,
  writeCallNotes,
} from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/**
 * #1043: the steps of a call's workflow. Each reads the call from the Postgres by its id: the call's text never goes
 * into the workflow's history (ADR-0014), only ids, seqs and what to do next.
 */
type CallActivities = {
  abandonUnjoinedBots(input: CallSessionStart): Promise<{ abandoned: number }>;
  reconcileCall(input: CallSessionStart): Promise<{ active: boolean }>;
  writeCallNotes(input: CallSessionStart): Promise<{ status: "written" | "already" | "skipped" }>;
  takeCallTurn(input: CallSessionStart & { seq: number | null; mayStart: boolean }): Promise<CallTurn>;
  speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string }): ReturnType<typeof speakCallReply>;
};

export function createCallActivities(
  deps: Pick<ActivityDeps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls">,
): CallActivities {
  return {
    async abandonUnjoinedBots(input: CallSessionStart) {
      return abandonUnjoinedBots(deps, input);
    },
    async reconcileCall(input: CallSessionStart) {
      return reconcileCall(deps, input);
    },
    async writeCallNotes(input: CallSessionStart) {
      return writeCallNotes(deps, input);
    },
    async takeCallTurn(input: CallSessionStart & { seq: number | null; mayStart: boolean }): Promise<CallTurn> {
      return takeCallTurn(deps, input);
    },
    async speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string }) {
      return speakCallReply(deps, input);
    },
  };
}

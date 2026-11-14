import type { CallSessionStart } from "@agora/contracts";
import {
  abandonUnjoinedBots,
  type CallTurn,
  giveUpCallRun,
  reconcileCall,
  speakCallReply,
  takeCallTurn,
  writeCallNotes,
} from "@agora/domain";
import { Context } from "@temporalio/activity";
import type { ActivityDeps } from "./index.ts";

type TurnFlags = { seq: number | null; mayStart: boolean; mayStartIfCalled?: boolean; mayHold?: boolean };

/**
 * #1043: the steps of a call's workflow. Each reads the call from the Postgres by its id: the call's text never goes
 * into the workflow's history (ADR-0014), only ids, seqs and what to do next.
 */
type CallActivities = {
  abandonUnjoinedBots(input: CallSessionStart): Promise<{ abandoned: number }>;
  reconcileCall(input: CallSessionStart): Promise<{ active: boolean }>;
  writeCallNotes(input: CallSessionStart): Promise<{ status: "written" | "already" | "skipped" }>;
  takeCallTurn(input: CallSessionStart & TurnFlags): Promise<CallTurn>;
  speakCallReply(
    input: CallSessionStart & { callAgentId: string; runId: string; replyBy?: number },
  ): ReturnType<typeof speakCallReply>;
  giveUpCallRun(input: CallSessionStart & { runId: string }): ReturnType<typeof giveUpCallRun>;
};

/** How often a call's wait for a reply tells Temporal it is alive, so a lost worker or the call's end reaches it. */
const HEARTBEAT_MS = 2_000;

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
    async takeCallTurn(input: CallSessionStart & TurnFlags): Promise<CallTurn> {
      return takeCallTurn(deps, input);
    },
    async speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string; replyBy?: number }) {
      // A wait of up to the call's deadline: the heartbeat carries the workflow's cancel (the call ended) to it.
      const context = Context.current();
      const beat = setInterval(() => context.heartbeat(), HEARTBEAT_MS);
      try {
        return await speakCallReply(deps, input, { signal: context.cancellationSignal });
      } finally {
        clearInterval(beat);
      }
    },
    async giveUpCallRun(input: CallSessionStart & { runId: string }) {
      return giveUpCallRun(deps, input);
    },
  };
}

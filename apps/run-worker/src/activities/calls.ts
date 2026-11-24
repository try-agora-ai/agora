import type { CallSessionStart } from "@agora/contracts";
import { type CallTurn, giveUpCallRun, speakCallReply, takeCallTurn, writeCallNotes } from "@agora/domain";
import { currentAttempt } from "./attempt.ts";
import type { ActivityDeps } from "./index.ts";

/**
 * #1043, #1217: the steps of a call's workflow. Each reads the call from the Postgres by its id: the call's text never
 * goes into the workflow's history (ADR-0014), only ids, seqs and what to do next.
 */
type CallActivities = {
  writeCallNotes(input: CallSessionStart): ReturnType<typeof writeCallNotes>;
  takeCallTurn(
    input: CallSessionStart & { seq: number | null; mayStart: boolean; people?: string[] },
  ): Promise<CallTurn>;
  speakCallReply(
    input: CallSessionStart & { callAgentId: string; runId: string; replyBy: number },
  ): ReturnType<typeof speakCallReply>;
  giveUpCallRun(input: CallSessionStart & { runId: string }): ReturnType<typeof giveUpCallRun>;
};

export function createCallActivities(
  deps: Pick<
    ActivityDeps,
    "db" | "redis" | "clock" | "logger" | "runLauncher" | "messageAttachments" | "calls" | "turnJudge" | "billing"
  >,
): CallActivities {
  return {
    async writeCallNotes(input: CallSessionStart) {
      // #1338: the step's attempt keys the notes' usage event.
      const attempt = currentAttempt();
      return writeCallNotes(deps, { ...input, ...(attempt && { attempt }) });
    },
    async takeCallTurn(
      input: CallSessionStart & { seq: number | null; mayStart: boolean; people?: string[] },
    ): Promise<CallTurn> {
      const attempt = currentAttempt();
      return takeCallTurn(deps, { ...input, ...(attempt && { attempt }) });
    },
    async speakCallReply(input: CallSessionStart & { callAgentId: string; runId: string; replyBy: number }) {
      return speakCallReply(deps, input);
    },
    async giveUpCallRun(input: CallSessionStart & { runId: string }) {
      return giveUpCallRun(deps, input);
    },
  };
}

/**
 * #1070, #1217: a worker without the calls on (`CALLS`) registers no step of a call: nothing starts a call's workflow
 * there, and the code stays for when calls are on.
 */
export function createCallActivitiesIfConfigured(
  deps: Parameters<typeof createCallActivities>[0],
): CallActivities | Record<string, never> {
  return deps.calls === undefined ? {} : createCallActivities(deps);
}

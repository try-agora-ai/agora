// #1043: the workflow of each call, on the Run Worker. The implementation is the Temporal client; no type of its SDK
// appears here.

export type CallSessions = {
  /** The call started: its workflow starts, to watch that every bot gets in before the join deadline. */
  watch(input: { callId: string; workspaceId: string; joinAt?: number }): Promise<void>;
  /** A line of the call is at `seq` of the Room's log; starts the call's workflow when it is not running. */
  tellLine(input: { callId: string; workspaceId: string; seq: number }): Promise<void>;
  /** #1217: the voice bridge finished saying the reply of `runId`; a workflow that already ended ignores it. */
  tellSpeechEnded(input: { callId: string; workspaceId: string; runId: string }): Promise<void>;
  /** The call ended; a workflow that already ended ignores it. */
  tellEnded(input: { callId: string; workspaceId: string }): Promise<void>;
};

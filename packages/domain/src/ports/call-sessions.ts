// #1043: the workflow of each call, on the Run Worker. The implementation is the Temporal client; no type of its SDK
// appears here.

export type CallSessions = {
  /** A line of the call is at `seq` of the Room's log; starts the call's workflow when it is not running. */
  tellLine(input: { callId: string; workspaceId: string; seq: number }): Promise<void>;
  /** The call ended; a workflow that already ended ignores it. */
  tellEnded(input: { callId: string; workspaceId: string }): Promise<void>;
};

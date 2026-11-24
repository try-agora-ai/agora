// #1328: asking the Run Worker for the turn of a Room's agents after a person's message that @mentions none. The
// implementation is the Temporal client; no type of its SDK appears here.

export type ChatTurnLauncher = {
  /**
   * Starts the turn of the message at `seq`: ids only cross, the worker reads the message. Starting it again for the
   * same message is a success that decides nothing again. Rejects when it could not be started.
   */
  launch(input: { workspaceId: string; roomId: string; seq: number }): Promise<void>;
  /** Ends the connection; for the shutdown of whoever holds the launcher. */
  close(): Promise<void>;
};

// #1045, #1328: the snapshot a turn is decided on: lines of one Room of one workspace, none after the decision.

/** A message of a Room or an utterance of a call, with the scope it was read from. */
export type Line = {
  workspaceId: string;
  roomId: string;
  seq: number;
  at: number;
  speaker: { kind: "person" | "agent"; name: string; id?: string };
  text: string;
};

export type SnapshotRefusal = { code: "mixed_scope" } | { code: "future_line" };

/**
 * The snapshot must be of one Room of one workspace, and nothing in it may come after the decision: the caller read it
 * with the requester's access, and a mixed or future line would let the decision see what that access did not.
 */
export function refuseSnapshot(input: {
  workspaceId: string;
  roomId: string;
  now: number;
  trigger: { kind: "line"; line: Line } | { kind: "tick" };
  recent: Line[];
}): SnapshotRefusal | null {
  const lines = input.trigger.kind === "line" ? [...input.recent, input.trigger.line] : input.recent;
  if (lines.some((line) => line.workspaceId !== input.workspaceId || line.roomId !== input.roomId)) {
    return { code: "mixed_scope" };
  }
  if (lines.some((line) => line.at > input.now)) return { code: "future_line" };
  if (input.trigger.kind === "line") {
    const { seq } = input.trigger.line;
    if (input.recent.some((line) => line.seq >= seq)) return { code: "future_line" };
  }
  return null;
}

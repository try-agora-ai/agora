import type { RealtimeTyping } from "@agora/contracts";

type TypingAuthor = RealtimeTyping["typing"][number];
type AgentStepKind = NonNullable<Extract<TypingAuthor, { type: "agent" }>["step"]>["kind"];

/** Who is writing, with the step of an agent as the moment it started by this browser's clock (#320). */
type LiveAgent = {
  type: "agent";
  id: string;
  step?:
    | { kind: Exclude<AgentStepKind, "waiting_for_run">; startedAt: number }
    | { kind: "waiting_for_run"; startedAt: number; agentId: string };
};
export type LiveAuthor = Extract<TypingAuthor, { type: "user" }> | LiveAgent;

/**
 * #467: who is typing and who is present in the open Room, apart from its log, so they reach only what shows them (the
 * typing line, the working line, the run labels, the faces) and never the conversation. The same value again is not
 * a change: nothing is told.
 */
export type LiveRoom = ReturnType<typeof createLiveRoom>;

/** The same list, in the same order: what the realtime stream sends again unchanged. */
const sameAs = <T>(one: readonly T[], other: readonly T[]) => JSON.stringify(one) === JSON.stringify(other);

export function createLiveRoom() {
  let typing: LiveAuthor[] = [];
  // The agents among them, apart: what the conversation shows of typing (its working line, its runs' labels).
  let agents: LiveAgent[] = [];
  let present: readonly string[] = [];
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  return {
    typing: () => typing,
    agents: () => agents,
    present: () => present,
    /** `next` from what is shown now; the same list again changes nothing. */
    setTyping(next: (shown: LiveAuthor[]) => LiveAuthor[]) {
      const value = next(typing);
      if (sameAs(value, typing)) return;
      typing = value;
      const working = value.filter((author): author is LiveAgent => author.type === "agent");
      if (!sameAs(working, agents)) agents = working;
      tell();
    },
    setPresent(people: readonly string[]) {
      if (sameAs(people, present)) return;
      present = people;
      tell();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

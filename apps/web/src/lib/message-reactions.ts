import type { ReactionEmoji, ReactionsResponse, RoomEvent } from "@agora/contracts";

type Reaction = ({ userId: string } | { agentId: string }) & { messageSeq: number; emoji: ReactionEmoji };
export const reactionAuthorId = (reaction: { userId: string } | { agentId: string }): string =>
  "userId" in reaction ? reaction.userId : reaction.agentId;
export type ReactionSnapshot = { lastSeq: number; reactions: Reaction[] };

/** The API accepts up to 50 message sequences in one snapshot request. */
export function reactionPages(seqs: number[]): number[][] {
  return Array.from({ length: Math.ceil(seqs.length / 50) }, (_, page) => seqs.slice(page * 50, (page + 1) * 50));
}

/** ADR-0100: a delayed read must not replace a snapshot with a greater cursor. */
export function mergeReactionSnapshot(
  snapshots: ReadonlyMap<number, ReactionSnapshot>,
  seqs: number[],
  response: ReactionsResponse,
): ReadonlyMap<number, ReactionSnapshot> {
  const next = new Map(snapshots);
  for (const seq of seqs) {
    const previous = snapshots.get(seq);
    if (previous && previous.lastSeq > response.lastSeq) continue;
    next.set(seq, { lastSeq: response.lastSeq, reactions: response.reactions.filter((row) => row.messageSeq === seq) });
  }
  return next;
}

/** Snapshots include every change up to their cursor; later events replace only their author's choice. */
export function reactionProjection(
  messages: number[],
  snapshots: ReadonlyMap<number, ReactionSnapshot>,
  events: RoomEvent[],
): ReadonlyMap<number, Reaction[]> {
  const changes = events
    .flatMap((event) => {
      switch (event.type) {
        case "reaction.changed":
          return [event];
        default:
          return [];
      }
    })
    .sort((a, b) => a.seq - b.seq);
  const current = new Map<number, Reaction[]>();
  for (const seq of messages) {
    const snapshot = snapshots.get(seq);
    const people = new Map((snapshot?.reactions ?? []).map((reaction) => [reactionAuthorId(reaction), reaction]));
    for (const event of changes) {
      if (event.payload.messageSeq !== seq || event.seq <= (snapshot?.lastSeq ?? 0)) continue;
      if (event.payload.emoji === null) people.delete(event.author.id);
      else
        people.set(event.author.id, {
          messageSeq: seq,
          ...(event.author.type === "user" ? { userId: event.author.id } : { agentId: event.author.id }),
          emoji: event.payload.emoji,
        });
    }
    current.set(seq, [...people.values()]);
  }
  return current;
}

/** A message outside the loaded projection has no reaction to show yet. */
export function reactionsFor(current: ReadonlyMap<number, Reaction[]>, messageSeq: number): Reaction[] {
  return current.get(messageSeq) ?? [];
}

type HistoryPage = {
  events: RoomEvent[];
  history: { kind: string };
  hasOlder: boolean;
  loadingOlder: boolean;
  olderFailed: boolean;
};

/** Hidden reaction-only pages need another page; visible lines and a failed/in-flight read keep ordinary pagination. */
export function shouldReadReactionHistory(page: HistoryPage): boolean {
  return (
    page.history.kind === "loaded" &&
    page.hasOlder &&
    !page.loadingOlder &&
    !page.olderFailed &&
    page.events.some((event) => event.type === "reaction.changed") &&
    !page.events.some((event) => event.type === "message.posted")
  );
}

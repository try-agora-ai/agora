import type { ReactionEmoji, ReactionsResponse, RoomEvent } from "@agora/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ApiClient, changeReaction, fetchReactions } from "@/lib/api.ts";
import { useReadSignal } from "./use-read-signal.ts";

type Reaction = ReactionsResponse["reactions"][number];
type Snapshot = { lastSeq: number; reactions: Reaction[] };

/** ADR-0100: snapshots cover old messages; events after each snapshot keep the visible projection live. */
export function useMessageReactions(client: ApiClient, roomId: string, events: RoomEvent[], onSignedOut: () => void) {
  const readSignal = useReadSignal(client, roomId);
  const scope = useMemo(() => ({ client, roomId }), [client, roomId]);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const [stored, setSnapshots] = useState<{ scope: typeof scope; value: ReadonlyMap<number, Snapshot> }>({
    scope,
    value: new Map(),
  });
  const [written, setLocal] = useState<{ scope: typeof scope; value: RoomEvent[] }>({ scope, value: [] });
  const snapshots = stored.scope === scope ? stored.value : new Map<number, Snapshot>();
  const local = written.scope === scope ? written.value : [];
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const callbacks = useRef({ onSignedOut });
  callbacks.current = { onSignedOut };
  const asked = useRef(new Map<number, AbortSignal>());
  const messages = events.filter((event) => event.type === "message.posted").map((event) => event.seq);
  const key = messages.join(",");
  useEffect(() => {
    const signal = readSignal();
    const seqs = (key === "" ? [] : key.split(",").map(Number)).filter(
      (seq) => !asked.current.has(seq) || asked.current.get(seq)?.aborted,
    );
    for (const seq of seqs) asked.current.set(seq, signal);
    setFailed(false);
    for (let start = 0; start < seqs.length; start += 50) {
      const page = seqs.slice(start, start + 50);
      void fetchReactions(client, roomId, page, signal).then((result) => {
        if (signal.aborted) return;
        if (!result.ok) {
          setFailed(true);
          for (const seq of page) asked.current.delete(seq);
          if (result.failure === "unauthenticated") callbacks.current.onSignedOut();
          return;
        }
        setSnapshots((known) => {
          const next = new Map(known.scope === scope ? known.value : []);
          for (const seq of page)
            if ((next.get(seq)?.lastSeq ?? -1) <= result.value.lastSeq)
              next.set(seq, {
                lastSeq: result.value.lastSeq,
                reactions: result.value.reactions.filter((reaction) => reaction.messageSeq === seq),
              });
          return { scope, value: next };
        });
      });
    }
  }, [client, roomId, key, retry, readSignal, scope]);

  const current = new Map<number, Reaction[]>();
  const changes = [...events, ...local]
    .filter((event) => event.type === "reaction.changed")
    .sort((a, b) => a.seq - b.seq);
  for (const seq of messages) {
    const snapshot = snapshots.get(seq);
    const people = new Map((snapshot?.reactions ?? []).map((reaction) => [reaction.userId, reaction]));
    for (const event of changes) {
      if (
        event.type !== "reaction.changed" ||
        event.payload.messageSeq !== seq ||
        event.seq <= (snapshot?.lastSeq ?? 0)
      )
        continue;
      if (event.payload.emoji === null) people.delete(event.author.id);
      else people.set(event.author.id, { messageSeq: seq, userId: event.author.id, emoji: event.payload.emoji });
    }
    current.set(seq, [...people.values()]);
  }
  return {
    current,
    failed,
    retry: () => {
      asked.current.clear();
      setRetry((value) => value + 1);
    },
    change: async (messageSeq: number, emoji: ReactionEmoji | null, eventId: string) => {
      const result = await changeReaction(client, roomId, { messageSeq, emoji, eventId });
      if (!result.ok) {
        if (result.failure === "unauthenticated") onSignedOut();
        throw new Error("Could not save reaction");
      }
      if (activeScope.current !== scope) return;
      setLocal((known) => ({
        scope,
        value: [
          ...(known.scope === scope ? known.value : []).filter((event) => event.eventId !== result.value.eventId),
          result.value,
        ],
      }));
    },
  };
}

import type { ReactionEmoji, RoomEvent } from "@agora/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ApiClient, changeReaction, fetchReactions } from "@/lib/api.ts";
import {
  mergeReactionSnapshot,
  type ReactionSnapshot,
  reactionPages,
  reactionProjection,
} from "@/lib/message-reactions.ts";
import { useReadSignal } from "./use-read-signal.ts";

/** ADR-0100: snapshots cover old messages; events after each snapshot keep the visible projection live. */
export function useMessageReactions(client: ApiClient, roomId: string, events: RoomEvent[], onSignedOut: () => void) {
  const readSignal = useReadSignal(client, roomId);
  const scope = useMemo(() => ({}), [client, roomId]);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const [stored, setSnapshots] = useState<{ scope: typeof scope; value: ReadonlyMap<number, ReactionSnapshot> }>({
    scope,
    value: new Map(),
  });
  const [written, setLocal] = useState<{ scope: typeof scope; value: ReadonlyMap<string, RoomEvent> }>({
    scope,
    value: new Map(),
  });
  const snapshots = stored.scope === scope ? stored.value : new Map<number, ReactionSnapshot>();
  const local = written.scope === scope ? written.value : new Map<string, RoomEvent>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState({});
  const callbacks = useRef(onSignedOut);
  callbacks.current = onSignedOut;
  const asked = useRef(new Map<number, AbortSignal>());
  const messages = events.filter((event) => event.type === "message.posted").map((event) => event.seq);
  const key = messages.join(",");
  useEffect(() => {
    const signal = readSignal();
    const seqs = key
      .split(",")
      .filter(Boolean)
      .map(Number)
      .filter((seq) => asked.current.get(seq)?.aborted !== false);
    for (const seq of seqs) asked.current.set(seq, signal);
    setFailed(false);
    for (const page of reactionPages(seqs)) {
      void fetchReactions(client, roomId, page, signal).then((result) => {
        if (signal.aborted) return;
        if (!result.ok) {
          setFailed(true);
          for (const seq of page) asked.current.delete(seq);
          if (result.failure === "unauthenticated") callbacks.current();
          return;
        }
        setSnapshots((known) => ({
          scope,
          value: mergeReactionSnapshot(known.scope === scope ? known.value : new Map(), page, result.value),
        }));
      });
    }
  }, [client, roomId, key, retry, readSignal, scope]);

  const current = reactionProjection(messages, snapshots, [...events, ...local.values()]);
  return {
    current,
    failed,
    retry: () => {
      asked.current.clear();
      setRetry({});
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
        value: new Map(known.scope === scope ? known.value : []).set(result.value.eventId, result.value),
      }));
    },
  };
}

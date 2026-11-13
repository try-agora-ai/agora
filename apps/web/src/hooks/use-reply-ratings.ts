import type { RateReplyBody, ReplyRating } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RateResult } from "@/components/agora/reply-rating.tsx";
import type { ApiClient } from "@/lib/api.ts";
import { fetchOwnRatings, rateReply } from "@/lib/reply-ratings.ts";
import { memoryFailureText } from "@/lib/room-memory.ts";

/** Launch pack: the reader's own ratings of the Room's replies, by seq, and how to change one. */
export function useReplyRatings(client: ApiClient, roomId: string, enabled: boolean, onSignedOut: () => void) {
  const [ratings, setRatings] = useState<{ roomId: string; value: ReadonlyMap<number, ReplyRating> }>();
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetchOwnRatings(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok)
        setRatings({ roomId, value: new Map(result.value.ratings.map((rating) => [rating.messageSeq, rating])) });
      else if (result.failure === "unauthenticated") signedOut.current();
    });
    return () => controller.abort();
  }, [client, roomId, enabled]);

  const rate = useCallback(
    async (seq: number, body: RateReplyBody): Promise<RateResult> => {
      const result = await rateReply(client, roomId, seq, body);
      if (!result.ok) {
        if (result.failure === "unauthenticated") signedOut.current();
        return {
          ok: false,
          message:
            result.failure === "refused"
              ? result.message
              : result.failure === "not_found"
                ? "This reply is no longer available."
                : memoryFailureText(result.failure),
        };
      }
      const down = body.rating === "down";
      setRatings((known) => {
        const next = new Map(known?.roomId === roomId ? known.value : []);
        next.set(seq, {
          messageSeq: seq,
          rating: body.rating,
          reason: down ? (body.reason ?? null) : null,
          note: down ? (body.note ?? null) : null,
          correctionSeq: result.value.correctionSeq ?? next.get(seq)?.correctionSeq ?? null,
        });
        return { roomId, value: next };
      });
      return { ok: true };
    },
    [client, roomId],
  );

  return { current: ratings?.roomId === roomId ? ratings.value : new Map<number, ReplyRating>(), rate };
}

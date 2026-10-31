import type { RoomEvent } from "@agora/contracts";
import { useRef } from "react";
import type { ApiFailure, RoomChangeResult } from "@/lib/api.ts";

export type RoomChangeAnswer = { ok: true; event: RoomEvent } | { ok: false; message: string | null };

/**
 * #441: sends a change to a Room with the eventId of its last attempt when that one got no definite answer, so trying
 * again gets the stored event back instead of a second change (#439); a definite answer, stored or refused, spends it.
 * `key` tells one change from another. Answers the event, or what to tell the person: `null` once signed out.
 */
export function useRoomChange(
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
  onSignedOut: () => void,
) {
  const pending = useRef<{ key: string; eventId: string } | null>(null);
  return async (key: string, send: (eventId: string) => Promise<RoomChangeResult>): Promise<RoomChangeAnswer> => {
    if (pending.current?.key !== key) pending.current = { key, eventId: crypto.randomUUID() };
    const result = await send(pending.current.eventId);
    if (result.ok) {
      pending.current = null;
      return { ok: true, event: result.value };
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return { ok: false, message: null };
    }
    if (result.failure !== "unreachable" && result.failure !== "unexpected" && result.failure !== "unavailable")
      pending.current = null;
    if (result.failure === "refused") return { ok: false, message: result.message };
    return { ok: false, message: result.failure === "not_found" ? "Room not found." : failureText(result.failure) };
  };
}

import type { CallPlatform, RoomEvent } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, fetchRoomCalls } from "@/lib/api.ts";

/**
 * #1293: where each call of the loaded events happened, so its card and its end are named after it. A call's
 * `call.started` says it; a call whose start is in an older page not loaded yet is looked up once in the Room's calls.
 * Until that answer, or when it fails, the call's platform is null and it reads only as a call.
 */
export function useCallPlatforms(
  client: ApiClient,
  roomId: string,
  events: readonly RoomEvent[],
): (callId: string) => CallPlatform | null {
  const started = new Map<string, CallPlatform>();
  const unknown = new Set<string>();
  for (const event of events) {
    if (event.type === "call.started") started.set(event.payload.callId, event.payload.platform);
  }
  for (const event of events) {
    if ((event.type === "call.utterance" || event.type === "call.ended") && !started.has(event.payload.callId))
      unknown.add(event.payload.callId);
  }
  const [listed, setListed] = useState<ReadonlyMap<string, CallPlatform>>(new Map());
  const missing = [...unknown].filter((callId) => !listed.has(callId)).join(",");
  useEffect(() => {
    if (missing === "") return;
    const controller = new AbortController();
    void fetchRoomCalls(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setListed(new Map(result.value.calls.map((call) => [call.callId, call.platform])));
    });
    return () => controller.abort();
  }, [client, roomId, missing]);
  return (callId) => started.get(callId) ?? listed.get(callId) ?? null;
}

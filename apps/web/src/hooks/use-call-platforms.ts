import type { CallPlatform, RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, fetchRoomCall } from "@/lib/api.ts";

/**
 * #1293: where each call of the loaded events happened, so its card and its end are named after it. A call's
 * `call.started` says it; a call whose start is in an older page not loaded yet is read once by its id, which finds it
 * however old it is (the Room's list holds only the newest calls). Until that answer, or when it fails, the call's
 * platform is null and it reads only as a call.
 */
export function useCallPlatforms(
  client: ApiClient,
  roomId: string,
  events: readonly RoomEvent[],
): (callId: string) => CallPlatform | null {
  const started = new Map<string, CallPlatform>();
  for (const event of events) {
    if (event.type === "call.started") started.set(event.payload.callId, event.payload.platform);
  }
  const unknown = new Set<string>();
  for (const event of events) {
    if ((event.type === "call.utterance" || event.type === "call.ended") && !started.has(event.payload.callId))
      unknown.add(event.payload.callId);
  }
  const [read, setRead] = useState<ReadonlyMap<string, CallPlatform>>(new Map());
  // Each call is asked for once per Room. The readings are cut short only when the Room changes, never by the answer
  // of another call: that answer renders again and changes `missing`.
  const asked = useRef(new Set<string>());
  const reading = useRef<AbortController | null>(null);
  useEffect(() => {
    void client;
    void roomId;
    const controller = new AbortController();
    reading.current = controller;
    asked.current = new Set();
    return () => controller.abort();
  }, [client, roomId]);
  const missing = [...unknown].filter((callId) => !read.has(callId)).join(",");
  useEffect(() => {
    const controller = reading.current;
    if (missing === "" || controller === null) return;
    for (const callId of missing.split(",")) {
      if (asked.current.has(callId)) continue;
      asked.current.add(callId);
      void fetchRoomCall(client, roomId, callId, controller.signal).then((result) => {
        if (!controller.signal.aborted && result.ok)
          setRead((known) => new Map(known).set(callId, result.value.platform));
      });
    }
  }, [client, roomId, missing]);
  return (callId) => started.get(callId) ?? read.get(callId) ?? null;
}

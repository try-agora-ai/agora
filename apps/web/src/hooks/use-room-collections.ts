import type { RoomCollectionListResponse, RoomEvent, RoomKnowledgeResponse } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, type ApiFailure, fetchRoomCollections, fetchRoomKnowledge } from "@/lib/api.ts";

export type LinkedCollection = RoomCollectionListResponse["collections"][number];

type Options = {
  client: ApiClient;
  roomId: string;
  /** Whether the Collections panel is open: the list is read only then. */
  open: boolean;
  /** The Room's log as this tab knows it. */
  log: { events: RoomEvent[] };
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

/**
 * The Collections of a Room (#248, #259): the list the Knowledge panel shows, read again whenever the log has a change
 * of them, which the Room's agents bring (ADR-0082). #758: nobody links or unlinks one in the Room.
 */
export function useRoomCollections({ client, roomId, open, log, failureText, onSignedOut }: Options) {
  const [collections, setCollections] = useState<LinkedCollection[] | null>(null);
  // #758: which agents brought each Collection, and what the Room requires (P9 included), read with the list.
  const [knowledge, setKnowledge] = useState<RoomKnowledgeResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read through refs, so a new callback from the parent does not read the list again.
  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;
  const failureRef = useRef(failureText);
  failureRef.current = failureText;

  const changes = log.events.filter(
    (event) => event.type === "collection.added" || event.type === "collection.removed",
  ).length;

  useEffect(() => {
    const controller = new AbortController();
    // `changes` is read so each change of the Room's Collections in the log reads the list again.
    if (!open || changes < 0) return;
    let current = true;
    void Promise.all([
      fetchRoomCollections(client, roomId, controller.signal),
      fetchRoomKnowledge(client, roomId, controller.signal),
    ]).then(([listed, known]) => {
      if (!current) return;
      if (listed.ok && known.ok) {
        setCollections(listed.value.collections);
        setKnowledge(known.value);
        setLoadError(null);
        return;
      }
      const failure = listed.ok ? (known.ok ? null : known.failure) : listed.failure;
      if (failure === "unauthenticated") signedOutRef.current();
      else if (failure !== null) setLoadError(failureRef.current(failure));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, roomId, open, changes]);

  return { collections, knowledge, loadError };
}

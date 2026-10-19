import type { LinkableCollectionListResponse, RoomCollectionListResponse, RoomEvent } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ApiClient,
  type ApiFailure,
  fetchLinkableCollections,
  fetchRoomCollections,
  linkRoomCollection,
  unlinkRoomCollection,
} from "@/lib/api.ts";

export type LinkedCollection = RoomCollectionListResponse["collections"][number];
export type LinkableCollection = LinkableCollectionListResponse["collections"][number];

type Options = {
  client: ApiClient;
  roomId: string;
  /** Whether the Collections panel is open: the list is read only then. */
  open: boolean;
  /** The Room's log as this tab knows it, and how an event the API answered with joins it. */
  log: { events: RoomEvent[]; record: (event: RoomEvent) => void };
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

/**
 * The Collections of a Room (#248, #259): the list the panel shows, read again whenever the log has a change of them
 * (made here or by another admin), and an admin's links and unlinks, each answered with its event. A change left
 * without an answer is tried again with the same `eventId`, so it is not made twice.
 */
export function useRoomCollections({ client, roomId, open, log, failureText, onSignedOut }: Options) {
  const [collections, setCollections] = useState<LinkedCollection[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LinkedCollection | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const uncertain = useRef(new Map<string, string>());
  // Read through refs, so a new callback from the parent does not read the list again.
  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;
  const failureRef = useRef(failureText);
  failureRef.current = failureText;

  const changes = log.events.filter(
    (event) => event.type === "collection.added" || event.type === "collection.removed",
  ).length;

  useEffect(() => {
    // `changes` is read so each change of the Room's Collections in the log reads the list again.
    if (!open || changes < 0) return;
    let current = true;
    void fetchRoomCollections(client, roomId).then((result) => {
      if (!current) return;
      if (result.ok) {
        setCollections(result.value.collections);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") signedOutRef.current();
      else setLoadError(failureRef.current(result.failure));
    });
    return () => {
      current = false;
    };
  }, [client, roomId, open, changes]);

  async function attempt<T extends { ok: true } | { ok: false; failure: string }>(
    key: string,
    send: (eventId: string) => Promise<T>,
  ): Promise<T> {
    const eventId = uncertain.current.get(key) ?? crypto.randomUUID();
    uncertain.current.set(key, eventId);
    const result = await send(eventId);
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unexpected")) {
      uncertain.current.delete(key);
    }
    return result;
  }

  const failureOf = (failure: Exclude<ApiFailure, "unauthenticated"> | "not_found") =>
    failure === "not_found" ? "Room not found." : failureText(failure);

  /** What "Add collection" offers, or the message to show when it could not be read. */
  const loadLinkable = useCallback(async (): Promise<LinkableCollection[] | string> => {
    const result = await fetchLinkableCollections(client, roomId);
    if (result.ok) return result.value.collections;
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      signedOutRef.current();
      return "Your session ended.";
    }
    return failureRef.current(result.failure);
  }, [client, roomId]);

  /** Links one Collection; resolves with what to show when it was not linked, or `null`. */
  async function link(collectionId: string): Promise<string | null> {
    const result = await attempt(`link:${collectionId}`, (eventId) =>
      linkRoomCollection(client, roomId, { eventId, collectionId }),
    );
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureOf(result.failure);
  }

  /** The removal confirmed; a failure stays in the confirmation, which can be tried again. */
  async function confirmRemove() {
    if (!removing) return;
    const collection = removing;
    setRemoveBusy(true);
    const result = await attempt(`unlink:${collection.id}`, (eventId) =>
      unlinkRoomCollection(client, roomId, collection.id, { eventId }),
    );
    setRemoveBusy(false);
    if (result.ok) {
      log.record(result.value);
      setRemoving(null);
      return;
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    setRemoveError(result.failure === "refused" ? result.message : failureOf(result.failure));
  }

  return {
    collections,
    loadError,
    loadLinkable,
    link,
    removing,
    removeBusy,
    removeError,
    /** "Remove" on a Collection: it waits for the confirmation. */
    remove: (collection: LinkedCollection) => {
      setRemoveError(null);
      setRemoving(collection);
    },
    confirmRemove,
    cancelRemove: () => setRemoving(null),
  };
}

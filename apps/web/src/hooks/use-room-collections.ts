import type { LinkableCollectionListResponse, RoomCollectionListResponse, RoomEvent } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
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
/** Why a Collection was not linked: the message to show, or the members of the Room who lack access to it (#301). */
export type LinkFailure = string | { withoutAccess: string[] };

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
 * (made here or by another admin), and an admin's links and unlinks, each answered with its event. ADR-0030: each
 * attempt keeps one `eventId` while it is tried again, so a change left without an answer is not made twice, and ends
 * with it: a link's goes with the selection of the dialog, an unlink's with the confirmation.
 */
export function useRoomCollections({ client, roomId, open, log, failureText, onSignedOut }: Options) {
  const readSignal = useReadSignal(client, roomId);
  const [collections, setCollections] = useState<LinkedCollection[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ collection: LinkedCollection; eventId: string } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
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
    void fetchRoomCollections(client, roomId, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) {
        setCollections(result.value.collections);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") signedOutRef.current();
      else setLoadError(failureRef.current(result.failure));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, roomId, open, changes]);

  const failureOf = (failure: Exclude<ApiFailure, "unauthenticated"> | "not_found") =>
    failure === "not_found" ? "Room not found." : failureText(failure);

  /** What "Add collection" offers, or the message to show when it could not be read. */
  const loadLinkable = useCallback(
    async (signal?: AbortSignal): Promise<LinkableCollection[] | string> => {
      const result = await fetchLinkableCollections(
        client,
        roomId,
        signal ? AbortSignal.any([readSignal(), signal]) : readSignal(),
      );
      if (result.ok) return result.value.collections;
      if (result.failure === "refused") return result.message;
      if (result.failure === "unauthenticated") {
        signedOutRef.current();
        return "Your session ended.";
      }
      return failureRef.current(result.failure);
    },
    [client, roomId],
  );

  /** Links one Collection with the `eventId` of its attempt; resolves with why it was not linked, or `null`. */
  async function link(collectionId: string, eventId: string): Promise<LinkFailure | null> {
    const result = await linkRoomCollection(client, roomId, { eventId, collectionId });
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused" && result.code === "members_without_access" && result.userIds) {
      return { withoutAccess: result.userIds };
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
    const { collection, eventId } = removing;
    setRemoveBusy(true);
    const result = await unlinkRoomCollection(client, roomId, collection.id, { eventId });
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
    removing: removing?.collection ?? null,
    removeBusy,
    removeError,
    /** "Remove" on a Collection: it waits for the confirmation, which tries again with the same `eventId`. */
    remove: (collection: LinkedCollection) => {
      setRemoveError(null);
      setRemoving({ collection, eventId: crypto.randomUUID() });
    },
    confirmRemove,
    cancelRemove: () => setRemoving(null),
  };
}

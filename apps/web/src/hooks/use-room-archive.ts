import type { RoomEvent } from "@agora/contracts";
import { useState } from "react";
import { type ApiClient, type ApiFailure, archiveRoom, restoreRoom } from "@/lib/api.ts";
import { archivedAfter } from "@/lib/room-members.ts";
import { useRoomChange } from "./use-room-change.ts";

type Change = "archive" | "restore";

/**
 * #441: whether the Room is archived, as it opened and then as its log says, so an archive or a restore made by
 * anyone reaches everyone with the Room open; and the person's own archive, confirmed first, and restore.
 */
export function useRoomArchive({
  client,
  roomId,
  opened,
  events,
  record,
  failureText,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  opened: boolean;
  events: RoomEvent[];
  /** Puts the event the API answered in the log, before the stream brings it. */
  record: (event: RoomEvent) => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
}) {
  const archived = archivedAfter(opened, events);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<Change | null>(null);
  const [error, setError] = useState<{ change: Change; message: string | null } | null>(null);
  const send = useRoomChange(failureText, onSignedOut);

  async function change(which: Change) {
    setBusy(which);
    setError(null);
    const answer = await send(which, (eventId) =>
      (which === "archive" ? archiveRoom : restoreRoom)(client, roomId, { eventId }),
    );
    setBusy(null);
    if (answer.ok) record(answer.event);
    else setError({ change: which, message: answer.message });
    return answer.ok;
  }

  return {
    archived,
    confirming,
    /** Opens the confirmation of "Archive Room". */
    ask: () => {
      setError(null);
      setConfirming(true);
    },
    // The confirmation does not close while the archive is on its way.
    cancel: () => setConfirming(false),
    confirm: async () => {
      if (await change("archive")) setConfirming(false);
    },
    archiving: busy === "archive",
    archiveError: error?.change === "archive" ? error.message : null,
    restore: () => void change("restore"),
    restoring: busy === "restore",
    restoreError: error?.change === "restore" ? error.message : null,
  };
}

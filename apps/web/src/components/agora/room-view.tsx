import type { MeResponse, RoomResponse } from "@agora/contracts";
import { Hash, Pencil, Users } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import { useRoomMembers } from "@/hooks/use-room-members.ts";
import { type ApiClient, type ApiFailure, joinRoom, renameRoom } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { nameAfter } from "@/lib/room-members.ts";
import { createTypingSignal } from "@/lib/typing-signal.ts";
import { AddPeopleDialog } from "./add-people-dialog.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { OnlinePeople } from "./online-people.tsx";
import { ReadOnlyBar } from "./read-only-bar.tsx";
import { RenameRoomDialog } from "./rename-room-dialog.tsx";
import { RoomComposer, type RoomComposerHandle } from "./room-composer.tsx";
import { RoomMembersPanel } from "./room-members-panel.tsx";
import { RoomMessage } from "./room-message.tsx";
import { SystemLine } from "./system-line.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { WorkHeader } from "./work-header.tsx";

type Props = {
  client: ApiClient;
  /** The tab's realtime connection, shared by the Rooms it opens. */
  realtime: Realtime;
  room: RoomResponse;
  workspaceName: string;
  user: MeResponse["user"];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The person is no longer a member: they left, or were removed while the Room was open (#14). */
  onRemoved: () => void;
  /** An Owner who read the Room joined it (#21): it now belongs in their Rooms. */
  onJoined?: () => void;
  /** The Room has a new name, renamed here or by someone else while it was open (#115). */
  onRenamed?: (name: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

// How close to the top the conversation must be scrolled to fetch older messages.
const LOAD_OLDER_THRESHOLD_PX = 48;

/**
 * Figma: Journey / 01 / Room ready, Work · current and Room / Empty / New room. The header, the conversation by seq,
 * or the start of the Room while it has no messages, and the composer.
 */
export function RoomView({
  client,
  realtime,
  room,
  workspaceName,
  user,
  failureText,
  onSignedOut,
  onRemoved,
  onJoined,
  onRenamed,
  banner,
}: Props) {
  const [showMembers, setShowMembers] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // The rename whose last attempt got no definite answer: the same name sent again keeps its eventId and gets the
  // stored event back; another name is another rename, with an eventId of its own.
  const pendingRename = useRef<{ eventId: string; name: string } | null>(null);
  const [addingPeople, setAddingPeople] = useState(false);
  const composer = useRef<RoomComposerHandle>(null);
  const [typingSignal] = useState(() => createTypingSignal((typing) => realtime.typing(room.id, typing)));
  // Leaving the Room with text in the composer ends the typing at once instead of after it expires.
  useEffect(() => () => typingSignal.changed(""), [typingSignal]);
  // Read through a ref, so a new callback from the parent does not reload the Room.
  const removedRef = useRef(onRemoved);
  removedRef.current = onRemoved;
  const renamedRef = useRef(onRenamed);
  renamedRef.current = onRenamed;
  // Leaving, the stream ending and the removal read in the log can all tell the same exit: the parent hears it once.
  const reportedRemoved = useRef(false);
  const removed = useCallback(() => {
    if (reportedRemoved.current) return;
    reportedRemoved.current = true;
    removedRef.current();
  }, []);

  const onEnded = removed;
  const onRefused = useCallback((text: string, message: string) => composer.current?.giveBack(text, message), []);
  const log = useRoomLog({
    client,
    realtime,
    roomId: room.id,
    failureText,
    onSignedOut,
    onRefused,
    onEnded,
  });
  const people = useRoomMembers({ client, room, user, log, failureText, onSignedOut, onLeft: removed });
  const { confirming } = people;
  const roomName = nameAfter(room.name, log.events);
  useEffect(() => {
    if (roomName !== room.name) renamedRef.current?.(roomName);
  }, [roomName, room.name]);
  // #21: an Owner who is not among the members reads the Room: no composer, and "Join Room" in its place. Members follow
  // the log, so joining, leaving or being removed switches it without reloading.
  const readOnly = !people.members.some((member) => member.userId === user.id);
  // An Owner removed by an admin keeps reading, so their stream does not end (#21): the removal read in the log is
  // what takes the Room out of their Work sidebar.
  const wasMember = useRef(!readOnly);
  useEffect(() => {
    if (wasMember.current && readOnly) removed();
    wasMember.current = !readOnly;
  }, [readOnly, removed]);
  const [joining, setJoining] = useState<"default" | "joining" | "failed">("default");
  // The eventId of a join left without a definite answer: trying again with it gets the stored entry back.
  const joinEventId = useRef<string | null>(null);

  async function join() {
    setJoining("joining");
    joinEventId.current ??= crypto.randomUUID();
    const result = await joinRoom(client, room.id, { eventId: joinEventId.current });
    if (result.ok) {
      joinEventId.current = null;
      log.record(result.value);
      setJoining("default");
      onJoined?.();
      return;
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    if (result.failure !== "unreachable" && result.failure !== "unexpected") joinEventId.current = null;
    setJoining("failed");
  }
  const leaving = confirming?.action === "leave";
  const confirmingName = confirming?.member.name ?? "";
  // pen.dev, Room / Members / Remove from Room: the consequence names the person by the first name.
  const firstName = confirmingName.split(" ")[0] ?? "";
  const present = new Set(log.present);
  const conversation = useRef<HTMLElement>(null);
  // Distance from the bottom while older messages load, so the reading position does not jump when they arrive.
  const keepFromBottom = useRef<number | null>(null);
  const stickToBottom = useRef(true);
  const names = new Map(people.members.map((member) => [member.userId, member.name]));
  // Who left keeps a name in the lines that mention them: the name recorded by each change of members.
  for (const event of log.events) {
    if (event.type !== "message.posted" && event.type !== "room.renamed" && !names.has(event.payload.userId)) {
      names.set(event.payload.userId, event.payload.name);
    }
  }

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    if (log.loadingOlder) {
      // Measured with the loading line already on top, so it shows (#111) and only the older page is compensated.
      keepFromBottom.current ??= element.scrollHeight - element.scrollTop;
    } else if (keepFromBottom.current !== null) {
      // The older page is on screen: the message being read stays where it was (#111).
      element.scrollTop = element.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  });

  /** Renames the Room; resolves with what to show when it was not renamed, or `null`. */
  async function rename(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (pendingRename.current?.name !== trimmed)
      pendingRename.current = { eventId: crypto.randomUUID(), name: trimmed };
    const result = await renameRoom(client, room.id, { eventId: pendingRename.current.eventId, name });
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unexpected")) {
      pendingRename.current = null;
    }
    if (result.ok) {
      log.record(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "not_found") return "Room not found.";
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
  }

  function onScroll() {
    const element = conversation.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < LOAD_OLDER_THRESHOLD_PX;
    if (element.scrollTop <= LOAD_OLDER_THRESHOLD_PX && log.hasOlder && !log.loadingOlder && !log.olderFailed) {
      void log.loadOlder();
    }
  }

  return (
    <div className="flex h-svh">
      <div className="flex h-svh min-w-0 flex-1 flex-col gap-5 px-7 pt-4 pb-5">
        <WorkHeader title={roomName}>
          <OnlinePeople
            people={people.members.filter((member) => member.userId !== user.id && present.has(member.userId))}
          />
          {people.isAdmin && (
            <Button
              variant="ghost"
              size="icon"
              className="size-9"
              aria-label="Rename Room"
              onClick={() => setRenaming(true)}
            >
              <Pencil className="size-5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-9 aria-expanded:bg-secondary"
            aria-label="Members"
            aria-expanded={showMembers}
            onClick={() => setShowMembers((shown) => !shown)}
          >
            <Users className="size-5" />
          </Button>
        </WorkHeader>
        {banner}
        <section
          ref={conversation}
          role="log"
          aria-label="Conversation"
          onScroll={onScroll}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto"
        >
          {log.history.kind === "loading" && <HistoryLoader kind="opening" />}
          {log.history.kind === "failed" && <p role="alert">{log.history.message}</p>}
          {log.history.kind === "loaded" && log.events.length === 0 && log.pending.length === 0 && (
            <div className="flex flex-1 items-center justify-center">
              <WorkEmptyState
                icon={Hash}
                title={`This is the start of ${roomName}`}
                description="Add people and agents to work together here. Everyone in the Room sees the whole conversation."
              >
                {people.isAdmin && (
                  <>
                    <Button variant="outline" onClick={() => setAddingPeople(true)}>
                      Add people
                    </Button>
                    {/* Adding agents comes with #17; the admin already sees where it will be. */}
                    <Button variant="outline" disabled>
                      Add agent
                    </Button>
                  </>
                )}
              </WorkEmptyState>
            </div>
          )}
          {log.loadingOlder && <HistoryLoader kind="earlier" />}
          {log.olderFailed && !log.loadingOlder && (
            <HistoryLoader kind="earlier-failed" onRetry={() => void log.loadOlder()} />
          )}
          {log.events.map((event) =>
            event.type === "message.posted" ? (
              <RoomMessage
                key={event.seq}
                side={event.author.id === user.id ? "end" : "start"}
                authorName={names.get(event.author.id) ?? "Unknown person"}
                text={event.payload.text}
              />
            ) : (
              <SystemLine key={event.seq} event={event} authorName={names.get(event.author.id) ?? "Someone"} />
            ),
          )}
          {log.pending.map((message) => (
            <RoomMessage
              key={message.eventId}
              side="end"
              authorName={user.name}
              text={message.text}
              delivery={{
                status: message.status,
                writtenAt: message.writtenAt,
                onRetry: () => log.retry(message.eventId),
              }}
            />
          ))}
        </section>
        {readOnly ? (
          <ReadOnlyBar state={joining} onJoin={() => void join()} />
        ) : (
          <RoomComposer
            ref={composer}
            roomName={roomName}
            onDraftChange={(text) => typingSignal.changed(text)}
            typingNames={log.typing.map(
              (author) => names.get(author.id) ?? (author.type === "agent" ? "An agent" : "Someone"),
            )}
            onSend={(text) => {
              stickToBottom.current = true;
              // Never waits for the network: the message joins the conversation as sending and is retried by itself (#13).
              log.send(text);
            }}
          />
        )}
      </div>
      {showMembers && (
        <RoomMembersPanel
          roomName={roomName}
          members={people.members}
          present={present}
          userId={user.id}
          isAdmin={people.isAdmin}
          busy={people.busy}
          error={people.memberError}
          onAddPeople={() => setAddingPeople(true)}
          onAction={(action, member) => void people.act(action, member)}
          onClose={() => setShowMembers(false)}
        />
      )}
      <AddPeopleDialog
        open={addingPeople}
        onClose={() => setAddingPeople(false)}
        roomName={roomName}
        workspaceName={workspaceName}
        loadCandidates={people.loadCandidates}
        onAdd={people.addPerson}
      />
      <RenameRoomDialog open={renaming} onClose={() => setRenaming(false)} roomName={roomName} onRename={rename} />
      <ConfirmDialog
        open={confirming !== null}
        onClose={people.cancelConfirm}
        title={leaving ? `Leave ${roomName}?` : `Remove ${confirmingName} from ${roomName}?`}
        description={
          leaving
            ? `You stop seeing ${roomName} and its conversation right away. An admin can add you again later.`
            : `${firstName} loses access to ${roomName} and its conversation right away. An admin can add ${firstName} again later.`
        }
        confirmLabel={leaving ? "Leave" : "Remove"}
        submittingLabel={leaving ? "Leaving…" : "Removing…"}
        submittingText={leaving ? `Leaving ${roomName}…` : `Removing ${confirmingName}…`}
        onConfirm={() => void people.confirm()}
        submitting={people.busy !== null && confirming !== null}
        submitError={people.confirmError}
      />
    </div>
  );
}

import type { MeResponse, RoomResponse } from "@agora/contracts";
import { Hash, Users } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import { useRoomMembers } from "@/hooks/use-room-members.ts";
import type { ApiClient, ApiFailure, RefusedMention } from "@/lib/api.ts";
import type { MentionTarget } from "@/lib/mentions.ts";
import type { Realtime } from "@/lib/realtime.ts";
import type { Outgoing } from "@/lib/send-queue.ts";
import { createTypingSignal } from "@/lib/typing-signal.ts";
import { AddAgentDialog } from "./add-agent-dialog.tsx";
import { AddPeopleDialog } from "./add-people-dialog.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { OnlinePeople } from "./online-people.tsx";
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
  /** The Room as opened; one read before #17 has no agents. */
  room: Omit<RoomResponse, "agents"> & { agents?: RoomResponse["agents"] };
  workspaceName: string;
  user: MeResponse["user"];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The person is no longer a member: they left, or were removed while the Room was open (#14). */
  onRemoved: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** The person saw the Room up to this seq, with it open and visible (#17). */
  onSeen?: (seq: number) => void;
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
  banner,
  onSeen,
}: Props) {
  const [showMembers, setShowMembers] = useState(false);
  const [addingPeople, setAddingPeople] = useState(false);
  const [addingAgents, setAddingAgents] = useState(false);
  const composer = useRef<RoomComposerHandle>(null);
  const [typingSignal] = useState(() => createTypingSignal((typing) => realtime.typing(room.id, typing)));
  // Leaving the Room with text in the composer ends the typing at once instead of after it expires.
  useEffect(() => () => typingSignal.changed(""), [typingSignal]);
  // Read through a ref, so a new callback from the parent does not reload the Room.
  const removedRef = useRef(onRemoved);
  removedRef.current = onRemoved;

  const seenRef = useRef(onSeen);
  seenRef.current = onSeen;

  const onEnded = useCallback(() => removedRef.current(), []);
  // Names come through a ref: the refusal of a mention says who, by the name the Room knows now (#17).
  const mentionName = useRef<(mention: { type: "agent" | "user"; id: string }) => string | undefined>(() => undefined);
  const onRefused = useCallback((outgoing: Outgoing, message: string, mention?: RefusedMention) => {
    const name = mention && mentionName.current(mention);
    const why = name
      ? `${name} is no longer available in this Room. Remove the mention to send.`
      : mention
        ? "Someone mentioned is no longer available in this Room. Remove the mention to send."
        : message;
    composer.current?.giveBack(outgoing.text, why, outgoing.mentions?.mentionSpans);
  }, []);
  const log = useRoomLog({
    client,
    realtime,
    roomId: room.id,
    failureText,
    onSignedOut,
    onRefused,
    onEnded,
  });
  const people = useRoomMembers({ client, room, user, log, failureText, onSignedOut, onLeft: onRemoved });
  const { confirming } = people;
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
    if (event.type.startsWith("member.") && "userId" in event.payload && !names.has(event.payload.userId)) {
      names.set(event.payload.userId, event.payload.name);
    }
  }
  // #17: the current name of each agent in the Room; one removed since shows as its mention was written.
  const agentNames = new Map(people.agents.map((agent) => [agent.agentId, agent.name]));
  const nameOf = (mention: { type: "agent" | "user"; id: string }) =>
    mention.type === "agent" ? agentNames.get(mention.id) : names.get(mention.id);
  mentionName.current = nameOf;
  const mentionCandidates: MentionTarget[] = [
    ...people.agents
      .filter((agent) => !agent.archived)
      .map((agent) => ({ type: "agent" as const, id: agent.agentId, name: agent.name })),
    ...people.members.map((member) => ({ type: "user" as const, id: member.userId, name: member.name })),
  ];

  // #17: the last seq on screen counts as seen while the tab is visible; a hidden tab tells it when it shows again.
  const lastShown = log.events.at(-1)?.seq ?? 0;
  const toldSeen = useRef(0);
  useEffect(() => {
    const tell = () => {
      if (document.visibilityState !== "visible" || lastShown <= toldSeen.current) return;
      toldSeen.current = lastShown;
      seenRef.current?.(lastShown);
    };
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => document.removeEventListener("visibilitychange", tell);
  }, [lastShown]);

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
        <WorkHeader title={room.name}>
          <OnlinePeople
            people={people.members.filter((member) => member.userId !== user.id && present.has(member.userId))}
          />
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
                title={`This is the start of ${room.name}`}
                description="Add people and agents to work together here. Everyone in the Room sees the whole conversation."
              >
                {people.isAdmin && (
                  <>
                    <Button variant="outline" onClick={() => setAddingPeople(true)}>
                      Add people
                    </Button>
                    <Button variant="outline" onClick={() => setAddingAgents(true)}>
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
                mentionSpans={event.payload.mentionSpans}
                nameOf={nameOf}
                mentionsYou={
                  event.author.id !== user.id &&
                  (event.payload.mentions ?? []).some((mention) => mention.type === "user" && mention.id === user.id)
                }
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
              mentionSpans={message.mentions?.mentionSpans}
              nameOf={nameOf}
              delivery={{
                status: message.status,
                writtenAt: message.writtenAt,
                onRetry: () => log.retry(message.eventId),
              }}
            />
          ))}
        </section>
        <RoomComposer
          ref={composer}
          roomName={room.name}
          onDraftChange={(text) => typingSignal.changed(text)}
          typingNames={log.typing.map(
            (author) => names.get(author.id) ?? (author.type === "agent" ? "An agent" : "Someone"),
          )}
          candidates={mentionCandidates}
          onViewMembers={() => setShowMembers(true)}
          onSend={(text, mentions) => {
            stickToBottom.current = true;
            // Never waits for the network: the message joins the conversation as sending and is retried by itself (#13).
            log.send(text, mentions.mentions.length > 0 ? mentions : undefined);
          }}
        />
      </div>
      {showMembers && (
        <RoomMembersPanel
          roomName={room.name}
          members={people.members}
          present={present}
          userId={user.id}
          isAdmin={people.isAdmin}
          busy={people.busy}
          error={people.memberError}
          onAddPeople={() => setAddingPeople(true)}
          onAction={(action, member) => void people.act(action, member)}
          onClose={() => setShowMembers(false)}
          agents={people.agents}
          busyAgent={people.busyAgent}
          onAddAgent={() => setAddingAgents(true)}
          onRemoveAgent={(agent) => void people.removeAgent(agent)}
        />
      )}
      <AddAgentDialog
        open={addingAgents}
        onClose={() => setAddingAgents(false)}
        roomName={room.name}
        loadCandidates={people.loadAgentCandidates}
        onAdd={people.addAgent}
      />
      <AddPeopleDialog
        open={addingPeople}
        onClose={() => setAddingPeople(false)}
        roomName={room.name}
        workspaceName={workspaceName}
        loadCandidates={people.loadCandidates}
        onAdd={people.addPerson}
      />
      <ConfirmDialog
        open={confirming !== null}
        onClose={people.cancelConfirm}
        title={leaving ? `Leave ${room.name}?` : `Remove ${confirmingName} from ${room.name}?`}
        description={
          leaving
            ? `You stop seeing ${room.name} and its conversation right away. An admin can add you again later.`
            : `${firstName} loses access to ${room.name} and its conversation right away. An admin can add ${firstName} again later.`
        }
        confirmLabel={leaving ? "Leave" : "Remove"}
        submittingLabel={leaving ? "Leaving…" : "Removing…"}
        submittingText={leaving ? `Leaving ${room.name}…` : `Removing ${confirmingName}…`}
        onConfirm={() => void people.confirm()}
        submitting={people.busy !== null && confirming !== null}
        submitError={people.confirmError}
      />
    </div>
  );
}

import type { MeResponse, RoomResponse } from "@agora/contracts";
import { Hash, Pencil, Users } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import { useRoomMembers } from "@/hooks/use-room-members.ts";
import { type ApiClient, type ApiFailure, joinRoom, type RefusedMention, renameRoom } from "@/lib/api.ts";
import type { MentionTarget } from "@/lib/mentions.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { nameAfter } from "@/lib/room-members.ts";
import type { Outgoing } from "@/lib/send-queue.ts";
import { createTypingSignal } from "@/lib/typing-signal.ts";
import { AddAgentDialog } from "./add-agent-dialog.tsx";
import { AddPeopleDialog } from "./add-people-dialog.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { OnlinePeople } from "./online-people.tsx";
import { ReadOnlyBar } from "./read-only-bar.tsx";
import { RenameRoomDialog } from "./rename-room-dialog.tsx";
import { ReplyQuote } from "./reply-quote.tsx";
import { RoomComposer, type RoomComposerHandle } from "./room-composer.tsx";
import { RoomMembersPanel } from "./room-members-panel.tsx";
import { RoomMessage } from "./room-message.tsx";
import { SystemLine } from "./system-line.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { WorkHeader } from "./work-header.tsx";
import { WorkingLine } from "./working-line.tsx";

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
  /** An Owner who read the Room joined it (#21), here or in another tab: it now belongs in their Rooms. */
  onJoined?: () => void;
  /** The Room has a new name, renamed here or by someone else while it was open (#115). */
  onRenamed?: (name: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** The person saw the Room up to this seq, with it open and visible (#17); resolves with whether the API took it. */
  onSeen?: (seq: number) => Promise<boolean>;
};

// How long a read the API did not take waits before it is sent again (#17).
const SEEN_RETRY_MS = 10_000;
// How close to the top the conversation must be scrolled to fetch older messages.
const LOAD_OLDER_THRESHOLD_PX = 48;
// How long a request reached from a reply's quote stays marked (#19).
const HIGHLIGHT_MS = 1_500;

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
  onSeen,
}: Props) {
  const [showMembers, setShowMembers] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // The rename whose last attempt got no definite answer: the same name sent again keeps its eventId and gets the
  // stored event back; another name is another rename, with an eventId of its own.
  const pendingRename = useRef<{ eventId: string; name: string } | null>(null);
  const [addingPeople, setAddingPeople] = useState(false);
  const [addingAgents, setAddingAgents] = useState(false);
  const composer = useRef<RoomComposerHandle>(null);
  const [typingSignal] = useState(() => createTypingSignal((typing) => realtime.typing(room.id, typing)));
  // Leaving the Room with text in the composer ends the typing at once instead of after it expires.
  useEffect(() => () => typingSignal.changed(""), [typingSignal]);
  // Read through a ref, so a new callback from the parent does not reload the Room.
  const removedRef = useRef(onRemoved);
  removedRef.current = onRemoved;
  const renamedRef = useRef(onRenamed);
  renamedRef.current = onRenamed;
  const joinedRef = useRef(onJoined);
  joinedRef.current = onJoined;
  // Leaving, the stream ending and the removal read in the log can all tell the same exit: the parent hears it once.
  const reportedRemoved = useRef(false);
  const removed = useCallback(() => {
    if (reportedRemoved.current) return;
    reportedRemoved.current = true;
    removedRef.current();
  }, []);

  const seenRef = useRef(onSeen);
  seenRef.current = onSeen;

  const onEnded = removed;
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
  // what takes the Room out of their Work sidebar. The entry read in the log is what puts it there, whether this tab
  // joined or another one did. A layout effect, so the parent hears it in the commit that swaps the band and the
  // composer, not in a passive effect React may run a task later.
  const wasMember = useRef(!readOnly);
  useLayoutEffect(() => {
    if (wasMember.current && readOnly) removed();
    if (!wasMember.current && !readOnly) joinedRef.current?.();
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
  const removingAgentName = people.removingAgent?.name ?? "";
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
  // #19: the reply of an agent taken out of the Room since keeps the name its last change of the Room recorded.
  const formerAgentNames = new Map<string, string>();
  for (const event of log.events) {
    if (event.type === "agent.added" || event.type === "agent.removed") {
      formerAgentNames.set(event.payload.agentId, event.payload.name);
    }
  }
  const agentName = (agentId: string) => agentNames.get(agentId) ?? formerAgentNames.get(agentId) ?? "Agent";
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
  // It counts as told only once the API took it: a failure is sent again when the tab shows again, with the next
  // message or after SEEN_RETRY_MS, and one telling at a time.
  const lastShown = log.events.at(-1)?.seq ?? 0;
  const shown = useRef(lastShown);
  shown.current = lastShown;
  const toldSeen = useRef(0);
  const telling = useRef(false);
  const mounted = useRef(false);
  const retrySeen = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tellSeen = useCallback(async () => {
    const seq = shown.current;
    if (telling.current || document.visibilityState !== "visible" || seq <= toldSeen.current) return;
    telling.current = true;
    const told = (await seenRef.current?.(seq)) ?? true;
    telling.current = false;
    if (!mounted.current) return;
    if (told) toldSeen.current = Math.max(toldSeen.current, seq);
    if (!told) retrySeen.current = setTimeout(() => void tellSeen(), SEEN_RETRY_MS);
    else if (shown.current > seq) void tellSeen();
  }, []);
  useEffect(() => {
    void tellSeen();
  }, [lastShown, tellSeen]);
  useEffect(() => {
    mounted.current = true;
    const onVisible = () => {
      clearTimeout(retrySeen.current);
      void tellSeen();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(retrySeen.current);
    };
  }, [tellSeen]);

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

  // #19: what a reply quotes. A request older than the loaded history is fetched alone, so the quote can name it.
  const loaded = new Map(log.events.map((event) => [event.seq, event]));
  const requestAt = (seq: number) => loaded.get(seq) ?? log.quoted.get(seq);
  const { fetchQuoted, loadThrough } = log;
  const missingRequests = log.events.flatMap((event) =>
    event.type === "message.posted" && event.payload.replyToSeq !== undefined && !loaded.has(event.payload.replyToSeq)
      ? [event.payload.replyToSeq]
      : [],
  );
  const missingKey = missingRequests.join();
  useEffect(() => {
    for (const seq of missingKey === "" ? [] : missingKey.split(",")) void fetchQuoted(Number(seq));
  }, [missingKey, fetchQuoted]);

  // #19: a click on a quote loads the history down to the request, scrolls to it and marks it for a moment.
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const [goingTo, setGoingTo] = useState<number | null>(null);
  async function goToRequest(seq: number) {
    if (await loadThrough(seq)) setGoingTo(seq);
  }
  useEffect(() => {
    if (goingTo === null) return;
    const target = conversation.current?.querySelector(`[data-seq="${goingTo}"]`);
    if (!target) return;
    stickToBottom.current = false;
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlighted(goingTo);
    setGoingTo(null);
  }, [goingTo]);
  useEffect(() => {
    if (highlighted === null) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  // #19: the agents writing, one line for the Room. Pinned above the composer while the conversation is scrolled up.
  // Counted by agent, not by name: an archived Atlas still working and the new Atlas are two.
  const writingAgents = [
    ...new Set(log.typing.filter((author) => author.type === "agent").map((author) => author.id)),
  ].map(agentName);
  const [atBottom, setAtBottom] = useState(true);

  function onScroll() {
    const element = conversation.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < LOAD_OLDER_THRESHOLD_PX;
    setAtBottom(stickToBottom.current);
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
          {/* A run's state (#18) has no line of its own in the conversation: while it works, the Room shows the
              working line, and then its reply (#19). */}
          {log.events.map((event) => {
            if (event.type === "run.state_changed") return null;
            if (event.type === "message.posted" && event.author.type === "agent") {
              const { replyToSeq } = event.payload;
              const request = replyToSeq === undefined ? undefined : requestAt(replyToSeq);
              return (
                <RoomMessage
                  key={event.seq}
                  seq={event.seq}
                  side="start"
                  actor="agent"
                  authorName={agentName(event.author.id)}
                  text={event.payload.text}
                  quote={
                    replyToSeq !== undefined &&
                    request?.type === "message.posted" && (
                      <ReplyQuote
                        authorName={
                          request.author.type === "agent"
                            ? agentName(request.author.id)
                            : (names.get(request.author.id) ?? "Unknown person")
                        }
                        text={request.payload.text}
                        onClick={() => void goToRequest(replyToSeq)}
                      />
                    )
                  }
                />
              );
            }
            return event.type === "message.posted" ? (
              <RoomMessage
                key={event.seq}
                seq={event.seq}
                highlighted={highlighted === event.seq}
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
            );
          })}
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
          {atBottom && <WorkingLine names={writingAgents} placement="inline" />}
        </section>
        {!atBottom && <WorkingLine names={writingAgents} placement="pinned" />}
        {readOnly ? (
          <ReadOnlyBar state={joining} onJoin={() => void join()} />
        ) : (
          <RoomComposer
            ref={composer}
            roomName={roomName}
            onDraftChange={(text) => typingSignal.changed(text)}
            typingNames={log.typing.flatMap((author) =>
              author.type === "user" ? [names.get(author.id) ?? "Someone"] : [],
            )}
            candidates={mentionCandidates}
            onViewMembers={() => setShowMembers(true)}
            onSend={(text, mentions) => {
              stickToBottom.current = true;
              // Never waits for the network: the message joins the conversation as sending and is retried by itself (#13).
              log.send(text, mentions.mentions.length > 0 ? mentions : undefined);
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
          agents={people.agents}
          busyAgent={people.busyAgent}
          onAddAgent={() => setAddingAgents(true)}
          onRemoveAgent={people.removeAgent}
        />
      )}
      <AddAgentDialog
        open={addingAgents}
        onClose={() => setAddingAgents(false)}
        roomName={roomName}
        loadCandidates={people.loadAgentCandidates}
        onAdd={people.addAgent}
      />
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
      <ConfirmDialog
        open={people.removingAgent !== null}
        onClose={people.cancelRemoveAgent}
        title={`Remove ${removingAgentName} from ${roomName}?`}
        description={`${removingAgentName} stops being available to mention in ${roomName}. An admin can add it again later.`}
        confirmLabel="Remove"
        submittingLabel="Removing…"
        submittingText={`Removing ${removingAgentName}…`}
        onConfirm={() => void people.confirmRemoveAgent()}
        submitting={people.busyAgent !== null}
        submitError={people.removeAgentError}
      />
    </div>
  );
}

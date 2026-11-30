import type { AttachmentResponse, MeResponse, ProblemCode, RoomResponse, RoomTurnTakingBody } from "@agora/contracts";
import { MessageCircle, MessageSquare } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useCitationStates } from "@/hooks/use-citation-states.ts";
import { useLivePresent, useLiveTyping } from "@/hooks/use-live-room.ts";
import { useReplyRuns } from "@/hooks/use-reply-runs.ts";
import { useRoomAgentKnowledge } from "@/hooks/use-room-agent-knowledge.ts";
import { useRoomArchive } from "@/hooks/use-room-archive.ts";
import { useRoomCall } from "@/hooks/use-room-call.ts";
import { useRoomCollections } from "@/hooks/use-room-collections.ts";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import { useRoomMembers } from "@/hooks/use-room-members.ts";
import { type RoomPermissions, useRoomPermissions } from "@/hooks/use-room-permissions.ts";
import { useRoomRuns } from "@/hooks/use-room-runs.ts";
import { useRoomTools } from "@/hooks/use-room-tools.ts";
import { useRunsNeedingAttention } from "@/hooks/use-runs-needing-attention.ts";
import {
  type ApiClient,
  type ApiFailure,
  type fetchRoomEvents,
  joinRoom,
  type MessageParts,
  type RefusedMention,
  renameRoom,
  rewriteDraft,
  saveRoomTurnTaking,
  saveRoomWelcome,
  uploadAttachment,
} from "@/lib/api.ts";
import type { CallAudioParticipant } from "@/lib/call-audio.ts";
import { citedSources, piecesOf } from "@/lib/citations.ts";
import { giveBackToComposerDraft } from "@/lib/composer-draft.ts";
import { lazyArea } from "@/lib/lazy-area.tsx";
import type { LiveRoom } from "@/lib/live-room.ts";
import type { MentionTarget } from "@/lib/mentions.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { nameAfter, type OpenedMember } from "@/lib/room-members.ts";
import {
  type SettingsSection,
  type SettingsStep,
  settingsSectionOf,
  showSettingsSection,
} from "@/lib/room-settings.ts";
import { BILLING_PATH, editAgentPath, runPath } from "@/lib/route.ts";
import type { Outgoing } from "@/lib/send-queue.ts";
import { createTypingSignal } from "@/lib/typing-signal.ts";
import { ArchivedBar, keptWith } from "./archived-bar.tsx";
import type { AuthorCardSubject } from "./author-card.tsx";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { CallAudioContext } from "./call-audio.tsx";
import { CallControl, type CallControlState, CallPeopleReport } from "./call-control.tsx";
import { CALL_BAND_ID, type CallPresence, CallStrip, type CallStripPerson } from "./call-strip.tsx";
import { Composer, type ComposerHandle } from "./composer.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FirstAgentButton } from "./first-agent-button.tsx";
import { PeopleGroup } from "./people-group.tsx";
import { ReadOnlyBar } from "./read-only-bar.tsx";
import { ROOM_CONTEXT_SOURCES_ID, RoomContext } from "./room-context.tsx";
import { RoomConversation } from "./room-conversation.tsx";
import { RoomSettings } from "./room-settings.tsx";
import { StartCallDialog } from "./start-call-dialog.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { WorkHeader } from "./work-header.tsx";

/**
 * #467: the header, with who else has the Room open read here: the same people again, or a change, draw only it,
 * never the conversation.
 */
function LiveWorkHeader({
  live,
  members,
  userId,
  personalTitle,
  personalFace,
  ...props
}: Omit<Extract<ComponentProps<typeof WorkHeader>, { context: "Room" }>, "online"> & {
  live: LiveRoom;
  members: Array<{ userId: string; name: string; photoVersion?: string | null }>;
  userId: string;
  /** ADR-0086, #903: a conversation has its title alone, with nothing of a Room's details nor who is present. */
  personalTitle?: string | undefined;
  /** ADR-0137: a direct message's other person, whose face goes before their name. */
  personalFace?: ReactNode;
}) {
  const present = new Set(useLivePresent(live));
  if (personalTitle !== undefined) return <WorkHeader context="Work" title={personalTitle} face={personalFace} />;
  return (
    <WorkHeader
      {...props}
      online={members.filter((member) => member.userId !== userId && present.has(member.userId))}
    />
  );
}

/** #467: the composer, with who is typing read here: someone typing draws only it, never the conversation. */
function LiveComposer({
  live,
  names,
  ...props
}: Omit<ComponentProps<typeof Composer>, "typingNames"> & { live: LiveRoom; names: ReadonlyMap<string, string> }) {
  const typing = useLiveTyping(live);
  return (
    <Composer
      {...props}
      typingNames={typing.flatMap((author) => (author.type === "user" ? [names.get(author.id) ?? "Someone"] : []))}
    />
  );
}

/** #467: Room settings, with who is present read here, for the faces of its People. */
function LiveRoomSettings({
  live,
  ...props
}: Omit<ComponentProps<typeof RoomSettings>, "present"> & { live: LiveRoom }) {
  return <RoomSettings {...props} present={new Set(useLivePresent(live))} />;
}

type Props = {
  client: ApiClient;
  /** #626: to the Tool's server, where the person connects their own account. */
  navigate: (url: string) => void;
  /** The tab's realtime connection, shared by the Rooms it opens. */
  realtime: Realtime;
  /**
   * The Room as opened; one read before #17 has no agents, one before #310 no member status, and one before #420 no
   * flags; one before #439 neither its archived state nor who archives or restores it.
   */
  room: Omit<
    RoomResponse,
    | "agents"
    | "members"
    | keyof RoomPermissions
    | "archived"
    | "canArchive"
    | "canRestore"
    | "turnTaking"
    | "canChangeTurnTaking"
    | "welcomeNewMembers"
    | "canChangeWelcome"
  > &
    Partial<RoomPermissions> &
    Partial<
      Pick<
        RoomResponse,
        | "archived"
        | "canArchive"
        | "canRestore"
        | "turnTaking"
        | "canChangeTurnTaking"
        | "welcomeNewMembers"
        | "canChangeWelcome"
      >
    > & {
      agents?: RoomResponse["agents"];
      members: OpenedMember[];
    };
  initialHistory?: ReturnType<typeof fetchRoomEvents>;
  /** #1233: the seq of the message the Room's link opens at; the Room opens at its end without one. */
  openAt?: number | undefined;
  workspaceName: string;
  user: MeResponse["user"];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The person is no longer a member: they left, or were removed while the Room was open (#14). */
  onRemoved: () => void;
  /** #310: the stream of the open Room ended because the person was suspended in it (#3, P5). */
  onSuspended?: () => void;
  /**
   * An Owner who read the Room joined it (#21), here or in another tab: it now belongs in their Rooms, with the name
   * its log gives now (#485), which may not be the one it had when it was opened.
   */
  onJoined?: (name: string) => void;
  /** The Room has a new name, renamed here or by someone else while it was open (#115). */
  onRenamed?: (name: string) => void;
  /** #441: the Room was archived, or restored, here or by someone else while it was open. */
  onArchived?: (archived: boolean, name: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** The person saw the Room up to this seq, with it open and visible (#17); resolves with whether the API took it. */
  onSeen?: (seq: number, keepalive?: boolean) => Promise<boolean>;
  /** #649: the mention the composer starts with, when "Try it in a Room" opened the Room. */
  initialMention?: MentionTarget;
  /** The text after it, when "Ask Atlas: …" in Work's search opened the Room. */
  initialText?: string | undefined;
  /** #471: when the person chose the Room, from which the skeleton's second is counted. */
  openedAt?: number | undefined;
  /** #647: opens the editor of a new agent, which the empty Room offers while the workspace has none. */
  onCreateAgent?: () => void;
  /** #635: "About" on an agent of Room settings opens Library → Agents. */
  onOpenAgents?: () => void;
  /** #422: "Manage in Library → Tools" in Room settings. */
  onOpenTools?: () => void;
  /** #648: where the line of a run that did not respond leads, for who the API says may go: the run in Runs, the agent's editor. */
  onOpenRun?: (runId: string) => void;
  onEditAgent?: (agentId: string) => void;
  /** #1340: where the line of a Run out of credits leads, for who manages billing (an Owner): Manage → Billing. */
  onOpenBilling?: (() => void) | undefined;
  /** #1235: "Open agent" of an agent's card, to its page in Library. */
  onOpenAgent?: ((agentId: string) => void) | undefined;
  /** ADR-0135: opens the direct message with a person of the Room, from "Message" in People. */
  onMessage?: ((userId: string) => Promise<string | null>) | undefined;
  /**
   * ADR-0086, #801: a conversation of the personal chat, drawn by this same view: its title in the header, Metis
   * answering, and nothing of a Room (no details, people, mentions, Join). `takeFirstMessages` hands over, once, what
   * was written on the home, which goes in order as any message of the composer.
   */
  personal?:
    | {
        title: string;
        takeFirstMessages?: () => Array<{ text: string; parts: MessageParts }>;
        /** ADR-0169: the agent of the catalog the conversation was opened with, who answers in place of Metis. */
        agentName?: string | undefined;
        /** #848: opens the item created by a proposal. */
        onOpenItem: (item: { kind: "skill"; id: string }) => void;
      }
    | undefined;
  /**
   * ADR-0135: a direct message, drawn by this same view: the other person's name alone in the header, with no Room
   * details, people panel nor memory; who is in it never changes.
   */
  direct?: { name: string; photo?: PersonPhoto | undefined } | undefined;
  /** #1231: where this browser keeps the composer's draft of this Room or direct message; none in the personal chat. */
  draftKey?: string | undefined;
};

// How long a read the API did not take waits before it is sent again (#17).
const SEEN_RETRY_MS = 10_000;
const SEEN_PAUSE_MS = 1_000;

// #457: the Room memory panel is a separate chunk to keep Work under the bundle limit.
const memoryPanel = lazyArea("room-memory-panel", () =>
  import("./room-memory-panel.tsx").then((module) => module.RoomMemoryPanel),
);
const { Area: RoomMemoryPanel } = memoryPanel;
// #1043, #1294: the Calls section of Room details, a separate chunk as Room memory.
const { Area: RoomCalls } = lazyArea("room-calls", () => import("./room-calls.tsx").then((module) => module.RoomCalls));
// #1328: Settings' switch of how the agents join the conversation, with its Switch, loaded when Settings opens: the Work
// chunk stays under its 500 kB (ADR-0074).
const { Area: RoomWelcome } = lazyArea("room-welcome", () =>
  import("./room-welcome.tsx").then((module) => module.RoomWelcome),
);
const { Area: RoomTurnTaking } = lazyArea("room-turn-taking", () =>
  import("./room-turn-taking.tsx").then((module) => module.RoomTurnTaking),
);
/** The Room's memory panel, preloaded by the screen tests. */
export const preloadRoomMemory = () => memoryPanel.preload();

/**
 * Figma: Journey / 01 / Room ready, Work · current and Room / Empty / New room. The header, the conversation by seq,
 * or the start of the Room while it has no messages, and the composer.
 */
export function RoomView({
  client,
  navigate,
  realtime,
  room,
  initialHistory,
  workspaceName,
  user,
  failureText,
  onSignedOut,
  onRemoved,
  onSuspended,
  onJoined,
  onRenamed,
  onArchived,
  banner,
  onSeen,
  onCreateAgent,
  initialMention,
  initialText,
  draftKey,
  openedAt,
  openAt,
  onOpenAgents,
  onOpenTools,
  onOpenRun,
  onEditAgent,
  onOpenBilling,
  onOpenAgent,
  onMessage,
  personal,
  direct,
}: Props) {
  // #420: Room settings beside the conversation, at the section the address names; closing it gives the focus back to
  // what opened it (the name or the faces).
  const [settings, setSettings] = useState<SettingsSection | null>(() =>
    personal || direct ? null : settingsSectionOf(window.location.search),
  );
  // ADR-0135: a direct message has no Room details nor People: known only after the view opened, it closes them.
  const isDirect = direct !== undefined;
  // ADR-0135: why "Message" did not open the direct message, shown in People where it was chosen.
  const [messageError, setMessageError] = useState<string | null>(null);
  useEffect(() => {
    if (isDirect) setSettings(null);
  }, [isDirect]);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const settingsName = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<{ target: HTMLElement; scroll?: boolean } | null>(null);
  const contextTrigger = useRef<HTMLElement>(document.body);
  // #421: adding people, agents or Collections is a step inside the panel, not a dialog over it.
  const [step, setStep] = useState<SettingsStep | null>(null);
  const showStep = (opened: SettingsStep, opener: Element | null) => {
    showSettings(opened, opener);
    setStep(opened);
  };
  // #435: Room context, the other view of the same panel: the sources of the reply whose "N sources" opened it.
  const [contextOpen, setContextOpen] = useState(false);
  // ADR-0116: Room memory is the third read-only view of the panel.
  const [memoryOpen, setMemoryOpen] = useState(false);
  // #1043, #1294: the call whose page the Calls section of Room details shows; null shows the Room's calls.
  const [openCallId, setOpenCallId] = useState<string | null>(null);
  const messageNavigation = useRef<((seq: number) => Promise<void>) | null>(null);
  const viewMessage = (seq: number) => {
    // Reveal the conversation before the shared navigation loads, scrolls to and highlights the source.
    if (window.matchMedia?.("(max-width: 1279px)").matches) {
      setMemoryOpen(false);
      setContextOpen(false);
    }
    void messageNavigation.current?.(seq);
  };
  const memoryTrigger = useRef<HTMLElement>(document.body);
  const [contextSeq, setContextSeq] = useState<number | null>(null);
  // #687: an opening by "N sources" takes the focus to the sources in Room context, once.
  const [sourcesOpened, setSourcesOpened] = useState(0);
  const showSettings = (section: SettingsSection, opener: Element | null = document.activeElement) => {
    if (isDirect) return;
    // A click does not focus a button in every browser: the trigger comes with it when it can.
    if (settings === null && !contextOpen && opener instanceof HTMLElement) settingsOpener.current = opener;
    setContextOpen(false);
    setMemoryOpen(false);
    setOpenCallId(null);
    setSettings(section);
    showSettingsSection(section);
  };
  /** Room context in place of Room settings, keeping who opened the panel for the focus when it closes. */
  const showContext = (opener: HTMLButtonElement) => {
    contextTrigger.current = opener;
    settingsOpener.current = opener;
    setSettings(null);
    setStep(null);
    showSettingsSection(null);
    setMemoryOpen(false);
    setContextOpen(true);
  };
  const toggleMemory = (trigger: HTMLElement) => {
    if (memoryOpen) {
      setMemoryOpen(false);
      returnFocus.current = { target: trigger };
      return;
    }
    memoryTrigger.current = trigger;
    setSettings(null);
    setStep(null);
    showSettingsSection(null);
    setContextOpen(false);
    setMemoryOpen(true);
  };
  /** #1043, #1294: a call's card in the chat opens its page in the Calls section of Room details. */
  const openCall = (trigger: HTMLElement, callId: string) => {
    showSettings("calls", trigger);
    setOpenCallId(callId);
  };
  const closeMemory = () => {
    setMemoryOpen(false);
    returnFocus.current = { target: memoryTrigger.current };
  };
  const closeContext = () => {
    setContextOpen(false);
    settingsOpener.current = null;
    returnFocus.current = { target: contextTrigger.current };
  };
  const closeSettings = () => {
    setSettings(null);
    setStep(null);
    showSettingsSection(null);
    // Opened by the address, nothing opened it here: the Room name takes the focus.
    const opener = settingsOpener.current;
    settingsOpener.current = null;
    returnFocus.current = { target: opener?.isConnected ? opener : (settingsName.current ?? document.body) };
  };
  useLayoutEffect(() => {
    if (returnFocus.current === null) return;
    const { target, scroll } = returnFocus.current;
    returnFocus.current = null;
    const controller = new AbortController();
    // #468: the browser reveals a content-visibility:auto line asynchronously before it can take focus.
    const frame = requestAnimationFrame(async () => {
      await target.scrollIntoView({ block: scroll ? "center" : "nearest" });
      if (!controller.signal.aborted) target.focus();
    });
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
    };
  }, [settings, contextOpen]);
  const showMembers = () => showSettings("people");
  // The rename whose last attempt got no definite answer: the same name sent again keeps its eventId and gets the
  // stored event back; another name is another rename, with an eventId of its own.
  const pendingRename = useRef<{ eventId: string; name: string } | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const [filesBack, setFilesBack] = useState<AttachmentResponse[]>();
  const [typingSignal] = useState(() => createTypingSignal((typing) => realtime.typing(room.id, typing)));
  // Leaving the Room with text in the composer ends the typing at once instead of after it expires.
  useEffect(() => () => typingSignal.changed(""), [typingSignal]);
  // Read through a ref, so a new callback from the parent does not reload the Room.
  const removedRef = useRef(onRemoved);
  removedRef.current = onRemoved;
  const suspendedRef = useRef(onSuspended);
  suspendedRef.current = onSuspended;
  const renamedRef = useRef(onRenamed);
  renamedRef.current = onRenamed;
  const archivedRef = useRef(onArchived);
  archivedRef.current = onArchived;
  // #441: what the person is writing, and what of it the archive of the Room left unsent, to keep in its place.
  const draft = useRef("");
  const [kept, setKept] = useState<string | null>(null);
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
  const readingEnded = useRef(false);

  const onEnded = useCallback(
    (reason: "not_a_member" | "suspended") => {
      readingEnded.current = true;
      const suspended = suspendedRef.current;
      if (reason === "suspended" && suspended) suspended();
      else removed();
    },
    [removed],
  );
  // #435: through a ref, as the names: the refusal is made once, and Room settings opens with what the Room has then.
  const viewAgents = useRef<() => void>(() => undefined);
  viewAgents.current = () => {
    setStep(null);
    showSettings("agents");
  };
  // Names come through a ref: the refusal of a mention says who, by the name the Room knows now (#17).
  const mentionName = useRef<(mention: { type: "agent" | "user"; id: string }) => string | undefined>(() => undefined);
  const onRefused = useCallback(
    (outgoing: Outgoing, message: string, mention?: RefusedMention, code?: ProblemCode, queueLimit?: number) => {
      // #441: sent before the archive reached this tab; the composer is gone, the archived Room keeps the text.
      if (code === "room_archived") {
        setKept((current) => keptWith(current, outgoing.text));
        return;
      }
      const name = mention && mentionName.current(mention);
      const why =
        code === "agent_queue_full"
          ? name && queueLimit
            ? `${name} already has ${queueLimit} requests waiting here. Try again when one finishes.`
            : message
          : name
            ? `${name} is no longer available in this Room. Remove the mention to send.`
            : mention
              ? "Someone mentioned is no longer available in this Room. Remove the mention to send."
              : message;
      // #435: an agent no longer mentionable leads to the Room's agents, where the person sees who is left.
      const action =
        code !== "agent_queue_full" && mention?.type === "agent"
          ? { label: "View Room agents", onClick: () => viewAgents.current() }
          : undefined;
      composer.current?.giveBack(outgoing.text, why, outgoing.mentions?.mentionSpans, action);
      // #709: and the files it went with, so they go again with it.
      const { attachments = [] } = outgoing.mentions ?? {};
      setFilesBack(attachments);
    },
    [],
  );
  const log = useRoomLog({
    client,
    realtime,
    roomId: room.id,
    initialHistory,
    openedAtSeq: room.lastSeq,
    failureText,
    onSignedOut,
    onRefused,
    onEnded,
    // #1231: the composer is gone, so the refused message goes back to the Room's kept draft.
    ...(draftKey !== undefined && {
      onRefusedAfterClosing: (outgoing: Outgoing) => giveBackToComposerDraft(draftKey, outgoing.text),
    }),
  });
  // #801: what was written on the home goes once the conversation is open: from here it is any message of the composer,
  // sent, retried or given back by the same log.
  const takeFirst = personal?.takeFirstMessages;
  const { send } = log;
  useEffect(
    () => {
      const first = takeFirst?.() ?? [];
      for (const { text, parts } of first) {
        send(text, parts);
      }
    },
    // Stryker disable next-line ArrayDeclaration: both callbacks are stable for this mounted view; a Room change remounts it.
    [takeFirst, send],
  );
  const runControls = useRoomRuns({ client, roomId: room.id, events: log.events, onSignedOut, failureText });
  const people = useRoomMembers({ client, room, user, log, failureText, onSignedOut, onLeft: removed });
  const { confirming } = people;
  const collections = useRoomCollections({
    client,
    roomId: room.id,
    open: settings !== null,
    log,
    failureText,
    onSignedOut,
  });
  const roomTools = useRoomTools({
    client,
    roomId: room.id,
    open: settings !== null,
    log,
    failureText,
    onSignedOut,
  });
  const knowledge = useRoomAgentKnowledge({
    client,
    roomId: room.id,
    // #758: Knowledge shows the suspended agents and groups the Collections by the active ones, as Agents does.
    open: settings === "agents" || settings === "collections",
    events: log.events,
    failureText,
    onSignedOut,
  });
  const permissions = useRoomPermissions(client, room, user.id, log.events);
  // #1328: how the Room's agents join the conversation, as read with the Room and as the admin last saved it.
  const [turnTaking, setTurnTaking] = useState(room.turnTaking ?? "natural");
  const [welcomeNewMembers, setWelcomeNewMembers] = useState(room.welcomeNewMembers ?? true);
  const roomName = nameAfter(room.name, log.events);
  const archive = useRoomArchive({
    client,
    roomId: room.id,
    opened: room.archived ?? false,
    events: log.events,
    record: log.record,
    failureText,
    onSignedOut,
  });
  const { archived } = archive;
  // #1043, #1215: the Room's call. Read only where one can be: a server with the call media (LIVEKIT_*) lets an admin
  // start one (canStartCall), and the log shows anyone else that one happened.
  // #1244 (ADR-0143): and a server with the meeting gateway lets a member bring agents to an external meeting.
  const callsShown =
    !personal &&
    (permissions.canStartCall ||
      permissions.canBringAgentToMeeting ||
      log.events.some((event) => event.type.startsWith("call.")));
  const roomCall = useRoomCall({
    client,
    roomId: room.id,
    enabled: callsShown,
    events: log.events,
    failureText,
    onSignedOut,
  });
  // #1070: Calls, and the cards of calls that open it, only where the server has calls: a member sees them once it
  // answered the call. One without the call media answers 404, and the Room shows nothing of the calls it had.
  const callsListed =
    callsShown && (permissions.canStartCall || permissions.canBringAgentToMeeting || roomCall.answered);
  // Which dialog is open: a call inside the Room, or (#1244) bringing agents to an external meeting.
  const [callDialog, setCallDialog] = useState<"room" | "meeting" | null>(null);
  // #1244: the agents of the call a meeting refused, picked again when Try again opens the dialog.
  const [againAgentIds, setAgainAgentIds] = useState<string[]>([]);
  const activeCall = roomCall.call;
  const startedCall =
    activeCall !== null &&
    log.events.some(
      (event) =>
        event.type === "call.started" && event.payload.callId === activeCall.callId && event.author.id === user.id,
    );
  // The parent hears each change the log brings, not the state the Room opened with.
  const wasArchived = useRef(archived);
  // A layout effect, so the band shows with what it keeps, in the same commit.
  useLayoutEffect(() => {
    if (wasArchived.current === archived) return;
    wasArchived.current = archived;
    // The composer goes with the archive: what was written in it stays, not sent, and is not kept twice.
    if (!archived) setKept(null);
    else {
      // Nobody types in an archived Room: whoever was typing stops being shown so to the others.
      typingSignal.changed("");
      if (draft.current.trim() !== "") {
        const text = draft.current;
        draft.current = "";
        setKept((current) => keptWith(current, text));
      }
    }
    archivedRef.current?.(archived, roomName);
  }, [archived, roomName, typingSignal]);
  useEffect(() => {
    if (roomName !== room.name) renamedRef.current?.(roomName);
  }, [roomName, room.name]);
  // #21: an Owner who is not among the members reads the Room: no composer, and "Join Room" in its place. Members follow
  // the log, so joining, leaving or being removed switches it without reloading.
  const readOnly = !people.members.some((member) => member.userId === user.id && member.status === "active");
  // An Owner removed by an admin keeps reading, so their stream does not end (#21): the removal read in the log is
  // what takes the Room out of their Work sidebar. The entry read in the log is what puts it there, whether this tab
  // joined or another one did. A layout effect, so the parent hears it in the commit that swaps the band and the
  // composer, not in a passive effect React may run a task later.
  const wasMember = useRef(!readOnly);
  useLayoutEffect(() => {
    if (wasMember.current && readOnly) removed();
    if (!wasMember.current && !readOnly) joinedRef.current?.(roomName);
    wasMember.current = !readOnly;
  }, [readOnly, removed, roomName]);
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
    if (result.failure !== "unreachable" && result.failure !== "unexpected" && result.failure !== "unavailable")
      joinEventId.current = null;
    setJoining("failed");
  }
  const leaving = confirming?.action === "leave";
  const confirmingName = confirming?.member.name ?? "";
  // pen.dev, Room / Members / Remove from Room: the consequence names the person by the first name.
  const firstName = confirmingName.split(" ")[0] ?? "";
  const removingAgentName = people.removingAgent?.name ?? "";
  const stickToBottom = useRef(true);
  const names = new Map(people.members.map((member) => [member.userId, member.name]));
  // ADR-0137: who has a provider photo, at its version; a member added since the Room opened shows initials until then.
  const photos = new Map(
    people.members.flatMap((member) => (member.photoVersion === null ? [] : [[member.userId, member.photoVersion]])),
  );
  // #310: a suspended member stays in the panel, marked, but is neither mentioned (#3, E5) nor counted among who is here.
  const active = people.members.filter((member) => member.status === "active");
  // Who left keeps a name in the lines that mention them: the name recorded by each change of members.
  for (const event of log.events) {
    if (event.type.startsWith("member.") && "userId" in event.payload && !names.has(event.payload.userId)) {
      names.set(event.payload.userId, event.payload.name);
    }
  }
  // #17: the current name of each agent in the Room; one removed since shows as its mention was written.
  const agentNames = new Map(people.agents.map((agent) => [agent.agentId, agent.name]));
  // #1215: who is in the call, as the Room knows them; the token's name for whoever the Room does not list.
  const whoIsInCall = (participant: CallAudioParticipant): CallStripPerson => {
    const agentName = agentNames.get(participant.identity);
    if (agentName !== undefined) return { kind: "agent", name: agentName, agentId: participant.identity };
    if (participant.identity.startsWith("agent_"))
      return { kind: "agent", name: participant.name, agentId: participant.identity };
    const version = photos.get(participant.identity);
    return {
      kind: "person",
      name: names.get(participant.identity) ?? participant.name,
      photo: version === undefined ? null : { userId: participant.identity, version },
    };
  };
  const CallAudioOfRoom = useContext(CallAudioContext);
  // #1294: who is connected to the call, told from inside its audio, for the header's call control.
  const [connectedToCall, setConnectedToCall] = useState<CallAudioParticipant[]>([]);
  const callStrip = (presence: CallPresence) => (
    <CallStrip
      presence={presence}
      meeting={
        activeCall === null || activeCall.platform === "livekit"
          ? undefined
          : {
              platform: activeCall.platform,
              state: activeCall.meetingState,
              agentNames: activeCall.agents.map((agent) => agent.name),
            }
      }
      // #1244 (ADR-0143): the link stays on the server, so Try again ends the refused call and opens the dialog with
      // its agents picked; the person pastes the link again. A failed end stays on the band, a failed start in the dialog.
      onRetry={() => {
        const agentIds = activeCall?.agents.map((agent) => agent.agentId) ?? [];
        void roomCall.end().then((ended) => {
          if (!ended) return;
          setAgainAgentIds(agentIds);
          setCallDialog("meeting");
        });
      }}
      retrying={roomCall.ending}
      whoIs={whoIsInCall}
      canEnd={canEndCall}
      ending={roomCall.ending}
      endError={roomCall.endError}
      onLeave={roomCall.leave}
      onEnd={() => void roomCall.end()}
    />
  );
  const canEndCall = permissions.canStartCall || startedCall;
  // #1294: whoever is out of the Room's call joins it from the header; the band is for who is in it, who may end it,
  // an error, and an external meeting, which nobody joins from here.
  const callBandShown =
    activeCall !== null &&
    (activeCall.platform !== "livekit" ||
      roomCall.connection !== null ||
      roomCall.presence.kind !== "out" ||
      canEndCall ||
      roomCall.endError !== null);
  const showCallBand = () => document.getElementById(CALL_BAND_ID)?.focus();
  // The agents the API says are in the call now; one that left or failed is not shown as in it.
  const agentsInCall: CallStripPerson[] = (activeCall?.agents ?? [])
    .filter((agent) => agent.state === "in_call")
    .map((agent) => ({ kind: "agent", name: agent.name, agentId: agent.agentId }));
  // For whoever has not joined: the other people the media server has in the call, as the Room names them, then the
  // agents.
  const inCallBeforeJoining: CallStripPerson[] = [
    ...(activeCall?.people ?? [])
      .filter((person) => person.userId !== user.id)
      .map((person): CallStripPerson => {
        const version = photos.get(person.userId);
        return {
          kind: "person",
          name: names.get(person.userId) ?? "Someone",
          photo: version === undefined ? null : { userId: person.userId, version },
        };
      }),
    ...agentsInCall,
  ];
  // #1294: the Room header's one call control: the ways to start a call while none goes on, the call while one does.
  const callControl: CallControlState | undefined =
    personal || !callsShown
      ? undefined
      : activeCall === null
        ? !archived && (permissions.canStartCall || permissions.canBringAgentToMeeting)
          ? {
              kind: "idle",
              canStart: permissions.canStartCall,
              canBring: permissions.canBringAgentToMeeting,
              onStart: () => setCallDialog("room"),
              onBring: () => setCallDialog("meeting"),
            }
          : undefined
        : activeCall.platform === "livekit"
          ? {
              kind: "room",
              presence: roomCall.connection !== null ? "in" : roomCall.presence.kind === "joining" ? "joining" : "out",
              who:
                roomCall.connection === null
                  ? inCallBeforeJoining
                  : connectedToCall.filter((participant) => !participant.self).map(whoIsInCall),
              onJoin: roomCall.join,
              onShow: showCallBand,
            }
          : { kind: "meeting", platform: activeCall.platform, who: agentsInCall, onShow: showCallBand };
  // #19: the reply of an agent taken out of the Room since keeps the name its last change of the Room recorded.
  const formerAgentNames = new Map<string, string>();
  for (const event of log.events) {
    if (event.type === "agent.added" || event.type === "agent.removed") {
      formerAgentNames.set(event.payload.agentId, event.payload.name);
    }
  }
  const agentName = (agentId: string) =>
    agentNames.get(agentId) ?? formerAgentNames.get(agentId) ?? (personal ? (personal.agentName ?? "Metis") : "Agent");
  // #1235: who wrote a message, with only what this view already shows: the Room's role and status, and the agent as
  // the API shows it to this person. Metis has no card.
  const authorCard = (author: { type: "user" | "agent"; id: string }): AuthorCardSubject | undefined => {
    if (personal) return undefined;
    if (author.type === "agent")
      return {
        kind: "agent",
        agentId: author.id,
        name: agentName(author.id),
        client,
        onOpen: onOpenAgent && (() => onOpenAgent(author.id)),
      };
    const member = people.members.find((each) => each.userId === author.id);
    return {
      kind: "person",
      userId: author.id,
      name: names.get(author.id) ?? "Unknown person",
      photo: { userId: author.id, version: photos.get(author.id) ?? null },
      role: member?.role,
      state: member === undefined ? "left" : member.status,
      self: author.id === user.id,
      onMessage: onMessage && (() => onMessage(author.id)),
    };
  };
  // #20: a line for each run that stopped or failed, for everyone; Dismiss and, #233, Try again only where the API
  // says the person may (#632).
  const attention = useRunsNeedingAttention({ client, roomId: room.id, userId: user.id, events: log.events });
  const citationStates = useCitationStates({ client, roomId: room.id, events: log.events });
  const replyRuns = useReplyRuns({ client, roomId: room.id, events: log.events });
  // #1158: a run a person stopped has no line of its own; its stop's line offers Try again, for who may.
  const stoppedByPerson = (run: (typeof attention.runs)[number]) =>
    run.status === "cancelled" && (run.reason === "stopped" || run.reason === "removed_from_queue");
  const stopRetries = new Map(
    attention.runs
      .filter((run) => stoppedByPerson(run) && run.canRetry && !archived)
      .map((run) => [run.runId, { onRetry: () => void attention.retry(run.runId), failed: run.failed === "retry" }]),
  );
  const notices = attention.runs
    .filter((run) => !stoppedByPerson(run))
    .map((run) => ({
      runId: run.runId,
      triggerSeq: run.triggerSeq,
      kind: run.status === "cancelled" ? ("stopped" as const) : ("not_responded" as const),
      agent: agentName(run.agentId),
      limit: run.status === "limit_reached" ? run.reason : undefined,
      cause: run.status === "failed" ? run.cause : undefined,
      onDismiss: run.canDismiss ? () => void attention.dismiss(run.runId) : undefined,
      // #441: an archived Room launches nothing again until it is restored (#439).
      onRetry: run.canRetry && !archived ? () => void attention.retry(run.runId) : undefined,
      failed: run.failed,
      // #648: why it failed stays in Runs (ADR-0040); the line only leads there, and to the agent, for who may go.
      seeRun: run.canSeeRun && onOpenRun ? { href: runPath(run.runId), open: () => onOpenRun(run.runId) } : undefined,
      editAgent:
        run.canEditAgent && onEditAgent
          ? { href: editAgentPath(run.agentId), open: () => onEditAgent(run.agentId) }
          : undefined,
      seeBilling:
        run.status === "limit_reached" &&
        (run.reason === "credit_limit" || run.reason === "plan_held" || run.reason === "agent_cap") &&
        onOpenBilling
          ? { href: BILLING_PATH, open: onOpenBilling }
          : undefined,
    }));
  const nameOf = (mention: { type: "agent" | "user"; id: string }) =>
    mention.type === "agent" ? agentNames.get(mention.id) : names.get(mention.id);
  mentionName.current = nameOf;
  const mentionCandidates: MentionTarget[] = [
    ...people.agents
      .filter((agent) => !agent.archived)
      .map((agent) => ({ type: "agent" as const, id: agent.agentId, name: agent.name })),
    ...active.map((member) => ({ type: "user" as const, id: member.userId, name: member.name })),
  ];

  // #17: only seqs shown while visible count as seen. #459: coalesce them until a pause, or flush on exit.
  // It counts as told only once the API took it: a failure is sent again when the tab shows again, with the next
  // message or after SEEN_RETRY_MS. Page exit may send a newer seq alongside an outstanding read: its response
  // cannot be awaited when the page's JavaScript is about to stop (#459).
  // #1233: opened by a message's link, only what showed since that message counts, until the person reaches the end.
  const [seenUpTo, setSeenUpTo] = useState<number | null>(openAt === undefined ? null : 0);
  const onShownUpTo = useCallback((seq: number) => {
    setSeenUpTo((current) => (current === null || seq === Number.POSITIVE_INFINITY ? null : Math.max(current, seq)));
  }, []);
  const loadedUpTo = log.events.at(-1)?.seq ?? 0;
  const lastShown = seenUpTo === null ? loadedUpTo : Math.min(loadedUpTo, seenUpTo);
  const latest = useRef(lastShown);
  latest.current = lastShown;
  const shown = useRef(0);
  const toldSeen = useRef(0);
  // Exit flushes unsent seqs without bringing forward the retry of a read already refused.
  const attemptedSeen = useRef(0);
  const telling = useRef(0);
  const flushAfterSeen = useRef(false);
  const mounted = useRef(false);
  const retrySeen = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const batchSeen = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tellSeen = useCallback(async (flush = false, keepalive = false) => {
    // #304: losing access cancels the pending read instead of flushing another request on exit.
    if (readingEnded.current) return;
    const seq = shown.current;
    if (telling.current > 0 && !keepalive) {
      if (flush) flushAfterSeen.current = true;
      return;
    }
    if ((!flush && document.visibilityState !== "visible") || seq <= toldSeen.current) return;
    clearTimeout(retrySeen.current);
    attemptedSeen.current = seq;
    telling.current++;
    const told = (await seenRef.current?.(seq, keepalive)) ?? true;
    telling.current--;
    if (told) toldSeen.current = Math.max(toldSeen.current, seq);
    const flushNext = flushAfterSeen.current;
    flushAfterSeen.current = false;
    if (flushNext && shown.current > attemptedSeen.current) {
      void tellSeen(true);
      return;
    }
    if (!mounted.current) return;
    if (!told) retrySeen.current = setTimeout(() => void tellSeen(), SEEN_RETRY_MS);
    else if (shown.current > seq && batchSeen.current === undefined)
      batchSeen.current = setTimeout(() => {
        batchSeen.current = undefined;
        void tellSeen();
      }, SEEN_PAUSE_MS);
  }, []);
  useEffect(() => {
    if (document.visibilityState !== "visible") return;
    shown.current = Math.max(shown.current, lastShown);
    clearTimeout(batchSeen.current);
    batchSeen.current = setTimeout(() => {
      batchSeen.current = undefined;
      void tellSeen();
    }, SEEN_PAUSE_MS);
  }, [lastShown, tellSeen]);
  useEffect(() => {
    mounted.current = true;
    const onPageHide = () => {
      clearTimeout(retrySeen.current);
      clearTimeout(batchSeen.current);
      batchSeen.current = undefined;
      if (shown.current > attemptedSeen.current) void tellSeen(true, true);
    };
    const onVisible = () => {
      clearTimeout(retrySeen.current);
      clearTimeout(batchSeen.current);
      batchSeen.current = undefined;
      if (document.visibilityState === "visible") {
        shown.current = Math.max(shown.current, latest.current);
        void tellSeen(true);
      } else onPageHide();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onPageHide);
      clearTimeout(retrySeen.current);
      clearTimeout(batchSeen.current);
      if (shown.current > attemptedSeen.current) void tellSeen(true);
    };
  }, [tellSeen]);

  /** #1328: saves how the Room's agents join the conversation; resolves with what to show when it was not saved. */
  async function changeTurnTaking(next: RoomTurnTakingBody["turnTaking"]): Promise<string | null> {
    const result = await saveRoomTurnTaking(client, room.id, next);
    if (result.ok) {
      setTurnTaking(result.value.turnTaking);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
  }

  /** #1411: saves whether the team's lead welcomes new members; resolves with what to show when it was not saved. */
  async function changeWelcome(next: boolean): Promise<string | null> {
    const result = await saveRoomWelcome(client, room.id, next);
    if (result.ok) {
      setWelcomeNewMembers(result.value.welcomeNewMembers);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
  }

  /** Renames the Room; resolves with what to show when it was not renamed, or `null`. */
  async function rename(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (pendingRename.current?.name !== trimmed)
      pendingRename.current = { eventId: crypto.randomUUID(), name: trimmed };
    const result = await renameRoom(client, room.id, { eventId: pendingRename.current.eventId, name });
    if (
      result.ok ||
      (result.failure !== "unreachable" && result.failure !== "unexpected" && result.failure !== "unavailable")
    ) {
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

  // #435: the reply Room context lists, with what its citations are now (#285).
  const contextEvent = log.events.find((event) => event.seq === contextSeq);
  const contextReply =
    contextEvent?.type === "message.posted" && contextEvent.author.type === "agent"
      ? {
          agentName: agentName(contextEvent.author.id),
          text: piecesOf(contextEvent.payload.text).reduce(
            (text, piece) => (piece.kind === "text" ? text + piece.text : text),
            "",
          ),
          createdAt: contextEvent.createdAt,
          citations: citedSources(
            room.id,
            contextEvent.seq,
            contextEvent.payload.citations ?? [],
            citationStates.get(contextEvent.seq),
            viewMessage,
          ),
        }
      : null;

  return (
    <div className="relative flex h-svh">
      {/* #1297: the conversation as wide as most of the work area, and reaching down to the composer: of the column's
          gap, only the composer's own gap-2 is left above it. The shell (room-shell.tsx) holds the same places. */}
      <div
        data-panel-open={settings !== null || contextOpen || memoryOpen}
        className="flex h-svh min-w-0 flex-1 flex-col gap-5 px-4 pt-4 pb-5 sm:px-6 max-xl:data-[panel-open=true]:hidden [&>:not(header)]:mx-auto [&>:not(header)]:w-full [&>:not(header)]:max-w-5xl [&>[data-composer-area]]:-mt-3"
      >
        <LiveWorkHeader
          live={log.live}
          members={active}
          userId={user.id}
          context="Room"
          title={roomName}
          personalTitle={personal?.title ?? direct?.name}
          personalFace={direct && <Avatar kind="person" name={direct.name} photo={direct.photo} className="size-6" />}
          settingsOpen={settings !== null}
          settingsRef={settingsName}
          toggleSettings={(trigger) => {
            if (settings === null) showSettings("people", trigger);
            else {
              // #886: the control that closed the panel stays on screen and keeps the focus, whichever opened it.
              settingsOpener.current = trigger;
              closeSettings();
            }
          }}
          showPeople={(trigger) => {
            setStep(null);
            showSettings("people", trigger);
          }}
          memoryOpen={memoryOpen}
          toggleMemory={toggleMemory}
          callAction={callControl && <CallControl state={callControl} />}
        />
        {banner}
        {callBandShown &&
          (roomCall.connection === null ? (
            callStrip(roomCall.presence)
          ) : (
            <CallAudioOfRoom url={roomCall.connection.url} token={roomCall.connection.token} onGone={roomCall.gone}>
              {(session) => (
                <>
                  {callStrip({ kind: "in", session })}
                  <CallPeopleReport participants={session.participants} onChange={setConnectedToCall} />
                </>
              )}
            </CallAudioOfRoom>
          ))}
        <RoomConversation
          messageNavigation={messageNavigation}
          readOnly={readOnly}
          openedAt={openedAt}
          personal={
            personal && {
              start: (
                <WorkEmptyState
                  icon={MessageSquare}
                  title={`Ask ${personal.agentName ?? "Metis"} anything`}
                  description="Only you can read this conversation."
                />
              ),
              failureText,
              onOpenItem: personal.onOpenItem,
            }
          }
          client={client}
          navigate={navigate}
          onSignedOut={onSignedOut}
          viewer={active.some((member) => member.userId === user.id) ? "member" : "reader"}
          citationStates={citationStates}
          replyRuns={replyRuns}
          // #666: the run of a reply in Runs, for who the API says sees it, the Owners.
          seeRun={(runId) => (onOpenRun ? { href: runPath(runId), open: () => onOpenRun(runId) } : undefined)}
          log={log}
          runs={runControls.runs}
          onRunAction={readOnly ? undefined : runControls.act}
          roomId={room.id}
          user={user}
          roomName={roomName}
          names={names}
          photos={photos}
          agentName={agentName}
          authorCard={authorCard}
          notices={notices}
          stopRetries={stopRetries}
          nameOf={nameOf}
          stickToBottom={stickToBottom}
          openAt={openAt}
          onShownUpTo={seenUpTo === null ? undefined : onShownUpTo}
          onOpenCall={callsListed ? (callId, trigger) => openCall(trigger, callId) : undefined}
          onSources={(seq, trigger) => {
            setContextSeq(seq);
            showContext(trigger);
            setSourcesOpened((count) => count + 1);
          }}
          sourcesShown={
            settings === null && contextOpen && contextSeq !== null
              ? { seq: contextSeq, controls: ROOM_CONTEXT_SOURCES_ID }
              : null
          }
          // ADR-0135, #1189: a direct message is not a Room: its start names the other person and who reads it.
          start={
            direct && (
              <WorkEmptyState
                icon={MessageCircle}
                title={`This is the start of your direct message with ${direct.name}`}
                description={`Only you and ${direct.name} can read these messages.`}
              />
            )
          }
          emptyPeople={
            <PeopleGroup
              who="room"
              people={active}
              agents={people.agents.filter((agent) => !agent.archived)}
              onOpen={showMembers}
            />
          }
          emptyActions={
            <>
              {permissions.canManageMembers && (
                <Button variant="outline" onClick={(event) => showStep("people", event.currentTarget)}>
                  Add people
                </Button>
              )}
              {permissions.canManageAgents && (
                <Button variant="outline" onClick={(event) => showStep("agents", event.currentTarget)}>
                  Add agent
                </Button>
              )}
              {onCreateAgent && <FirstAgentButton client={client} onCreate={onCreateAgent} />}
            </>
          }
        />
        {runControls.error && !runControls.confirming && (
          <p role="alert" className="text-13 text-destructive">
            {runControls.error}
          </p>
        )}
        {archived ? (
          <ArchivedBar
            canRestore={permissions.canRestore}
            restoring={archive.restoring}
            error={archive.restoreError}
            onRestore={archive.restore}
            kept={kept}
          />
        ) : readOnly ? (
          <ReadOnlyBar state={joining} onJoin={() => void join()} />
        ) : (
          <LiveComposer
            live={log.live}
            names={names}
            ref={composer}
            roomName={roomName}
            draftKey={draftKey}
            initialMention={initialMention}
            initialText={initialText}
            {...(personal && {
              mentionable: false,
              autoFocus: true,
              placeholder: `Ask ${personal.agentName ?? "Metis"}…`,
            })}
            {...(isDirect && { mentionable: false })}
            onDraftChange={(text) => {
              draft.current = text;
              typingSignal.changed(text);
            }}
            candidates={mentionCandidates}
            {...(!personal && {
              // ADR-0122: a message to an agent at work goes into its run; "Stop and send" asks it afresh instead.
              working: [...runControls.runs.values()]
                .filter((run) => run.status === "working")
                .map((run) => ({ id: run.agentId, name: agentName(run.agentId) })),
              onStopAndSend: (agentIds: string[], text: string, mentions: MessageParts) => {
                stickToBottom.current = true;
                void runControls.stopAgents(agentIds).then((stopped) => {
                  if (stopped) log.send(text, mentions);
                  else
                    composer.current?.giveBack(
                      text,
                      "Couldn't stop the agent. Try again in a moment.",
                      mentions.mentionSpans,
                    );
                });
              },
            })}
            onViewMembers={showMembers}
            filesBack={filesBack}
            onAttach={async (file) => {
              const result = await uploadAttachment(client, room.id, file);
              if (result.ok) return { ok: true, attachment: result.value };
              if (result.failure === "refused") return { ok: false, message: result.message };
              if (result.failure === "unauthenticated") onSignedOut();
              return { ok: false, message: "Try again in a moment." };
            }}
            onRewrite={async (text, style) => {
              const result = await rewriteDraft(client, room.id, text, style);
              if (result.ok) return { ok: true, text: result.value.text };
              if (result.failure === "refused") return { ok: false, message: result.message };
              if (result.failure !== "unauthenticated") return { ok: false, message: failureText(result.failure) };
              onSignedOut();
              return { ok: false, message: failureText("unexpected") };
            }}
            onSend={(text, mentions) => {
              stickToBottom.current = true;
              // Never waits for the network: the message joins the conversation as sending and is retried by itself (#13).
              const parts = mentions.mentions.length > 0 || mentions.attachments !== undefined;
              log.send(text, parts ? mentions : undefined);
            }}
          />
        )}
      </div>
      {memoryOpen && !personal && (
        <Suspense fallback={null}>
          <RoomMemoryPanel
            client={client}
            roomId={room.id}
            events={log.events}
            nameOf={(userId) => names.get(userId) ?? "Someone"}
            onClose={closeMemory}
            onSignedOut={onSignedOut}
            onViewMessage={viewMessage}
          />
        </Suspense>
      )}
      {settings === null && contextOpen && (
        <RoomContext
          roomName={personal?.title ?? roomName}
          {...(personal && personal.agentName === undefined && { scope: "Metis answers only from what you can read." })}
          reply={contextReply}
          onViewAnswer={() => {
            closeContext();
            returnFocus.current = {
              target: contextTrigger.current,
              scroll: true,
            };
          }}
          onBack={personal ? undefined : () => showSettings("people")}
          onClose={closeContext}
          sourcesOpened={sourcesOpened}
          onSourcesFocused={() => setSourcesOpened(0)}
        />
      )}
      {settings !== null && (
        <LiveRoomSettings
          live={log.live}
          roomName={roomName}
          section={settings}
          onSection={(section) => showSettings(section)}
          onClose={closeSettings}
          step={step}
          onStep={setStep}
          adding={{
            workspaceName,
            loadPeople: people.loadCandidates,
            onAddPerson: people.addPerson,
            onRequestAccess: people.requestAccess,
            onRequestAgentEntryAccess: people.requestAgentEntryAccess,
            loadAgents: people.loadAgentCandidates,
            agentsInRoom: (knowledge.knowledge?.agents ?? people.agents).map((agent) => agent.agentId),
            onPreviewAgent: people.previewAgentEntry,
            onAddAgent: people.addAgent,
            // The API names members by id; the Room's members, as the log has them, give their names.
            memberName: (userId) => people.members.find((member) => member.userId === userId)?.name ?? "A member",
          }}
          permissions={permissions}
          userId={user.id}
          members={people.members}
          busy={people.busy}
          error={messageError ?? people.memberError}
          canMessage={onMessage !== undefined}
          onAction={(action, member) => {
            setMessageError(null);
            if (action === "message") void onMessage?.(member.userId).then(setMessageError);
            else void people.act(action, member);
          }}
          agents={people.agents}
          knowledge={knowledge.knowledge}
          knowledgeError={knowledge.error}
          knowledgePending={knowledge.pending}
          onRefreshKnowledge={knowledge.refresh}
          onRequestKnowledgeAccess={people.requestKnowledgeAccess}
          busyAgent={people.busyAgent}
          onRemoveAgent={people.removeAgent}
          onAboutAgent={onOpenAgents}
          tools={roomTools.tools}
          toolsError={roomTools.loadError}
          onOpenTools={onOpenTools}
          collections={collections.collections}
          roomKnowledge={collections.knowledge}
          collectionsError={collections.loadError}
          onRename={rename}
          // #441: an archived Room takes no one in until it is restored (#439).
          onJoin={readOnly && !archived ? () => void join() : undefined}
          archived={archived}
          onArchive={permissions.canArchive ? archive.ask : undefined}
          turnTaking={
            people.agents.length > 0 ? (
              <Suspense fallback={null}>
                <RoomTurnTaking
                  turnTaking={turnTaking}
                  canChange={!archived && (room.canChangeTurnTaking ?? false)}
                  onChange={changeTurnTaking}
                />
                {!archived && room.canChangeWelcome === true && (
                  <RoomWelcome welcomeNewMembers={welcomeNewMembers} onChange={changeWelcome} />
                )}
              </Suspense>
            ) : undefined
          }
          calls={
            callsListed ? (
              <Suspense fallback={null}>
                <RoomCalls
                  client={client}
                  roomId={room.id}
                  events={log.events}
                  callId={openCallId}
                  onOpenCall={setOpenCallId}
                  onSignedOut={onSignedOut}
                />
              </Suspense>
            ) : undefined
          }
        />
      )}
      <StartCallDialog
        // One per place, so a link typed for a meeting does not linger in the other.
        key={callDialog ?? "closed"}
        place={callDialog ?? "room"}
        initialAgentIds={againAgentIds}
        open={callDialog !== null}
        onClose={() => {
          setCallDialog(null);
          setAgainAgentIds([]);
        }}
        agents={people.agents.filter((agent) => !agent.archived)}
        onSubmit={roomCall.start}
      />
      <ConfirmDialog
        className="top-1/3 translate-y-0"
        open={runControls.confirming !== null}
        onClose={runControls.cancel}
        title={`Stop ${agentName(runControls.confirming?.agentId ?? "")}?`}
        description={`${agentName(runControls.confirming?.agentId ?? "")} stops now and nothing of its answer is posted. What it already did in other Tools stays done.`}
        confirmLabel="Stop"
        submittingLabel="Stop"
        submittingText="An action already running in another Tool finishes first."
        onConfirm={runControls.confirm}
        submitting={runControls.busy}
        submitError={runControls.error}
      />
      <ConfirmDialog
        open={archive.confirming}
        onClose={archive.cancel}
        title={`Archive ${roomName}?`}
        description={`${roomName} becomes read-only and moves to Archived for everyone in it. Queued runs, runs in progress and pending approvals are canceled. An admin can restore it, and nothing is deleted.`}
        confirmLabel="Archive"
        submittingLabel="Archiving…"
        submittingText={`Archiving ${roomName}…`}
        onConfirm={() => void archive.confirm()}
        submitting={archive.archiving}
        submitError={archive.archiveError}
      />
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

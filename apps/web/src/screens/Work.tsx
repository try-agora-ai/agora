import type { MeResponse, RoomResponse } from "@agora/contracts";
import { Hash, LockKeyhole, MessageSquare } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AppSidebar } from "@/components/agora/app-sidebar.tsx";
import { AreaLoading } from "@/components/agora/area-loading.tsx";
import { ConnectionBanner } from "@/components/agora/connection-banner.tsx";
import { ConversationHome, type FirstMessage } from "@/components/agora/conversation-home.tsx";
import { ConversationList, NewConversationItem, UNTITLED_CONVERSATION } from "@/components/agora/conversation-list.tsx";
import { FirstAgentButton } from "@/components/agora/first-agent-button.tsx";
import { LoadError } from "@/components/agora/load-error.tsx";
import { NewRoomDialog } from "@/components/agora/new-room-dialog.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { CONVERSATION_ID } from "@/components/agora/room-conversation.tsx";
import { RoomNoAccess } from "@/components/agora/room-no-access.tsx";
import { RoomShell } from "@/components/agora/room-shell.tsx";
import { RoomView } from "@/components/agora/room-view.tsx";
import { SkipLink } from "@/components/agora/skip-link.tsx";
import { WorkEmptyState } from "@/components/agora/work-empty-state.tsx";
import { WorkHeader } from "@/components/agora/work-header.tsx";
import { focusWorkSearch, WorkSearchField, WorkSearchResults } from "@/components/agora/work-search.tsx";
import { Button } from "@/components/ui/button";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { useConnectionBanner } from "@/hooks/use-connection-banner.ts";
import { useConversations } from "@/hooks/use-conversations.ts";
import { usePageFocus, usePageTitle } from "@/hooks/use-page-title.ts";
import { useProviderReturn } from "@/hooks/use-provider-return.ts";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { useWorkSearch } from "@/hooks/use-work-search.ts";
import { useWorkShortcuts } from "@/hooks/use-work-shortcuts.ts";
import type { ListedRoom } from "@/lib/api.ts";
import {
  type ApiClient,
  type ApiFailure,
  addRoomAgent,
  createRoom,
  fetchCollections,
  fetchConversation,
  type fetchRoomEvents,
  fetchRooms,
  markRoomRead,
} from "@/lib/api.ts";
import { readLastRoom, rememberLastRoom } from "@/lib/last-room.ts";
import { lazyArea } from "@/lib/lazy-area.tsx";
import { loadMarkdown } from "@/lib/load-markdown.ts";
import { followLocation } from "@/lib/location.ts";
import { forgetOutbox } from "@/lib/outbox.ts";
import { personalChatOn } from "@/lib/personal-chat.ts";
import { openReadChannel } from "@/lib/read-across-tabs.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { withRoomMention } from "@/lib/room-mentions.ts";
import { type RoomOpening, startConversationOpening, startRoomOpening } from "@/lib/room-opening.ts";
import {
  ACCOUNTS_PATH,
  AGENTS_PATH,
  ALL_ROOMS_PATH,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  collectionPath,
  conversationPath,
  editAgentPath,
  libraryPageOf,
  managePageOf,
  NEW_AGENT_PATH,
  NEW_CONVERSATION_PATH,
  PEOPLE_PATH,
  pagePathOf,
  RUNS_PATH,
  roomPath,
  routeOf,
  runPath,
  SKILLS_PATH,
  TOOLS_PATH,
} from "@/lib/route.ts";
import { ManageArea } from "./ManageArea.tsx";

// #457: Library is a chunk of its own, downloaded when the person enters it.
const library = lazyArea("library", () =>
  import("@/components/agora/library-area.tsx").then((module) => module.LibraryArea),
);
const { Area: LibraryArea } = library;
/** Library in, as the screen tests render it. */
export const preloadLibrary = library.preload;

// #457: the Markdown parser downloads as Work does, beside the reading of the Room, which waits for it.
void loadMarkdown();

type Props = {
  client: ApiClient;
  realtime: Realtime;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  /** The address the page was opened at; a Room's address opens that Room. */
  initialPath: string;
  initialOpening?: RoomOpening;
  /** The query of that address: on Library → Connections, the provider's return (#247). */
  initialSearch: string;
  /** Leaves the web for a provider's authorization (#257). */
  navigate: (url: string) => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  /** The session ended while the page was open. */
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  /** #474: who the person is changed (they left the workspace or stopped being an Owner): the session is read again. */
  onSessionChanged: () => void;
};

// How often the list of Rooms is read again while no Room is open (#17), or the one open is without access (#310).
const LIST_POLL_MS = 30_000;

/**
 * ADR-0086: what a Room's answer shows of a conversation: its owner alone, a plain member, with no agents and nothing to
 * change. A Room rarely reads so (its creator is an admin), and only this one asks `/conversations/:id`.
 */
const mayBeConversation = (room: RoomResponse, userId: string) =>
  room.members.length === 1 &&
  // Stryker disable next-line OptionalChaining: the length check guarantees member zero exists; TypeScript still requires the guard.
  room.members[0]?.userId === userId &&
  room.members[0].role === "member" &&
  room.agents.length === 0 &&
  !room.canRename &&
  !room.canManageMembers &&
  !room.archived;

/** Search stays reachable when the navigation is collapsed or in its mobile drawer. */
function WorkShortcuts({
  onSearch,
  onNewRoom,
  searchAvailable,
}: {
  onSearch: () => void;
  onNewRoom: () => void;
  searchAvailable: boolean;
}) {
  const { setOpen, setOpenMobile, isMobile } = useSidebar();
  useWorkShortcuts({
    onNewRoom,
    onSearch: () => {
      if (!searchAvailable) return false;
      flushSync(() => {
        setOpen(true);
        setOpenMobile(isMobile);
      });
      onSearch();
      return true;
    },
  });
  return null;
}

type RoomState =
  | { kind: "loading"; roomId: string }
  | { kind: "loaded"; room: RoomResponse; history: ReturnType<typeof fetchRoomEvents> }
  | { kind: "not-found"; roomId: string }
  | { kind: "failed"; roomId: string; message: string };

/** Work: the sidebar with the person's Rooms and, in the center, the Room the address points to. */
export function Work({
  client,
  realtime,
  user,
  workspace,
  initialPath,
  initialOpening,
  initialSearch,
  navigate,
  failureText,
  onSignedOut,
  onSignOut,
  onSessionChanged,
}: Props) {
  const { providerReturn, toolReturn, landing, dismiss } = useProviderReturn(initialPath, initialSearch);
  const [path, setPath] = useState(landing);
  const [reopening, setReopening] = useState(() =>
    routeOf(landing).kind === "home" ? readLastRoom(user.id, workspace.id) : null,
  );
  const [rooms, setRooms] = useState<ListedRoom[] | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  // Bumped to read the open Room again from the API: an Owner who left it goes back to reading it (#21).
  const [roomReads, setRoomReads] = useState(0);
  // #310: the Room whose stream ended with `suspended` while it was open; its No access screen says so (#3, E5).
  const [lostWhileOpen, setLostWhileOpen] = useState<{ roomId: string; name: string } | null>(null);
  // #649: the Room "Try it in a Room" opened for an agent, and whether adding the agent to it failed.
  const [trying, setTrying] = useState<{ roomId: string; agent: { id: string; name: string }; failed: boolean } | null>(
    null,
  );
  // Here, not in the Room: outside one the band still shows the browser being offline. Another Room opens a new
  // connection, so the count of a drop starts over with it, as when the page opens (#121, Connecting).
  const connection = useConnectionBanner(realtime);
  // #651: the search of Work and its shortcuts; C is New Room.
  const search = useWorkSearch(client, onSignedOut);
  const route = routeOf(path);
  // #474: Manage's page, for an Owner; anyone else's address under Manage is Work's home, as it was.
  const managePage = workspace.role === "owner" && route.kind === "manage" ? managePageOf(path) : null;
  const personalChat = personalChatOn();
  const history = useConversations({
    client,
    enabled: personalChat && managePage === null && libraryPageOf(route) === null,
    onSignedOut,
    failureText,
  });
  // ADR-0086: a conversation of the personal chat opens and is read as a Room is, by the same reading and the same view.
  const conversationOpen = route.kind === "conversation";
  const roomId =
    route.kind === "room"
      ? route.roomId
      : route.kind === "conversation"
        ? route.conversationId
        : personalChat
          ? null
          : reopening;
  // #921 removes the staged activation and makes this home the Work entry for everyone.
  const chatHome = personalChat && (route.kind === "home" || route.kind === "new-conversation");
  // #475: the tab's name and, on a move to another page, the focus, from what `main` shows.
  const main = useRef<HTMLElement>(null);
  usePageTitle(main);
  // #741, #777: an editor opens over its page, which stays the page for the focus (`pagePathOf`).
  usePageFocus(main, pagePathOf(path));
  useEffect(() => {
    if (initialOpening && initialOpening.roomId !== roomId) initialOpening.controller.abort();
  }, [initialOpening, roomId]);
  // #310 (#3, P5): a Room the person is suspended in opens on its name alone, without reading the Room or its log. Until
  // the list arrives, the one whose stream just ended that way counts as such.
  const listedRoom = roomId === null ? undefined : rooms?.find((listed) => listed.id === roomId);
  // #471: when the address came to name this Room, so the skeleton's second (#111) is counted from the click, not from
  // when the Room's conversation mounts.
  const opened = useRef<{ roomId: string | null; at: number } | null>(null);
  if (opened.current?.roomId !== roomId) opened.current = { roomId, at: Date.now() };
  const openedAt = opened.current.at;
  const roomSuspended =
    listedRoom === undefined ? roomId !== null && lostWhileOpen?.roomId === roomId : listedRoom.access === "suspended";

  /** Sets the "@" of a Room in the list (#17). Only the state setter inside: stable for the effects that call it. */
  const markMentioned = useCallback(
    (id: string, mentioned: boolean) => setRooms((listed) => withRoomMention(listed, id, mentioned)),
    [],
  );

  // #17: the "@" of a Room follows what this tab learned last about it, in the order of `clock`. A mention heard live
  // or a read the API took is newer than a list asked for before it, so that list does not undo it; a list asked for
  // after replaces it. A read on its way (`at: null`) counts the Room as seen until the API answers; refused, it is
  // dropped and the next list decides. Neither the list nor `room.mentioned` carries a seq, so this order stands in for
  // "the highest seq wins".
  const clock = useRef(0);
  const known = useRef(new Map<string, { mentioned: boolean; at: number | null }>());
  // When this tab last saw each Room join its list (created, or joined by an Owner, #21) or leave it.
  const membership = useRef(new Map<string, { member: boolean; at: number }>());
  // #310: when this tab heard the stream of each Room end with `suspended`.
  const suspension = useRef(new Map<string, number>());
  /** The list the API answered for a request made at `askedAt`, with the changes it could not know yet. */
  const fromList = useCallback((listed: ListedRoom[], askedAt: number, shown: ListedRoom[]) => {
    const after = (at: number | null | undefined) => at !== undefined && (at === null || at > askedAt);
    const changedSince = (id: string, member: boolean) => {
      const fact = membership.current.get(id);
      return fact?.member === member && after(fact.at);
    };
    const fresh = listed
      .filter((other) => !changedSince(other.id, false))
      .map((other): ListedRoom => {
        // A suspension heard since is newer than the list: the Room stays without access until a later list.
        if (after(suspension.current.get(other.id))) return { ...other, mentioned: false, access: "suspended" };
        const fact = known.current.get(other.id);
        return fact && after(fact.at) ? { ...other, mentioned: fact.mentioned } : other;
      });
    // A Room created or joined since is newer than the list: it stays first, as it was put there. One left since
    // stays out.
    const addedSince = shown.filter(
      (other) => changedSince(other.id, true) && !fresh.some((listedRoom) => listedRoom.id === other.id),
    );
    return [...addedSince, ...fresh];
  }, []);
  const readChannel = useRef<ReturnType<typeof openReadChannel> | null>(null);
  const seen = useCallback(
    async (id: string, seq: number, keepalive = false) => {
      const reading = { mentioned: false, at: null };
      known.current.set(id, reading);
      markMentioned(id, false);
      const told = await markRoomRead(client, id, seq, keepalive);
      if (told) readChannel.current?.tell(id);
      // A mention heard meanwhile replaced this read: it stays the newest.
      if (known.current.get(id) === reading) {
        if (told) known.current.set(id, { mentioned: false, at: ++clock.current });
        else known.current.delete(id);
      }
      return told;
    },
    [client, markMentioned],
  );

  // The Room open and visible sees its mentions at once; read through a ref, so the listener is set once.
  const openRoomId = useRef<string | null>(null);
  openRoomId.current = roomId;
  useEffect(
    () =>
      realtime.onMention((mentionedIn) => {
        if (mentionedIn === openRoomId.current && document.visibilityState === "visible") return;
        known.current.set(mentionedIn, { mentioned: true, at: ++clock.current });
        markMentioned(mentionedIn, true);
      }),
    [realtime, markMentioned],
  );

  const showPath = useCallback(
    (next: string) => {
      const home = routeOf(next).kind === "home";
      setReopening(home ? readLastRoom(user.id, workspace.id) : null);
      // #108, #470: home rechecks membership even when it points at the Room that is already open.
      if (home) setRoomReads((reads) => reads + 1);
      setPath(next);
    },
    [user.id, workspace.id],
  );
  useEffect(() => followLocation(showPath));
  // #474: Manage is only for Owners; anyone else at its address is at Work's home, with its address.
  useEffect(() => {
    if (route.kind !== "manage" || workspace.role === "owner") return;
    window.history.replaceState(window.history.state, document.title, "/");
    showPath(window.location.pathname);
  }, [route.kind, workspace.role, showPath]);

  const listShown = useRef(false);
  const roomsReading = useReadRetry(
    useCallback(
      async (signal: AbortSignal) => {
        const askedAt = clock.current;
        return { result: await fetchRooms(client, signal), askedAt };
      },
      [client],
    ),
    ({ result, askedAt }) => {
      if (result.ok) {
        // #310 (#3, P5): a Room listed without access keeps nothing the person wrote in it, even when its stream never
        // told this tab, as with a Room not open when the suspension came.
        for (const listed of result.value.rooms) if (listed.access === "suspended") forgetOutbox(client, listed.id);
        listShown.current = true;
        setRoomsError(null);
        setRooms((shown) => fromList(result.value.rooms, askedAt, shown ?? []));
      } else if (result.failure === "unauthenticated") onSignedOut();
      // A list already on screen stays as it is until the next reading.
      else if (!listShown.current) setRoomsError(failureText(result.failure));
    },
  );
  const loadRooms = roomsReading.load;

  // #441: the filter "Archived" of the list, read when it is shown and again each time it opens.
  const [showArchived, setShowArchived] = useState(false);
  const [archivedRooms, setArchivedRooms] = useState<ListedRoom[] | null>(null);
  const [archivedError, setArchivedError] = useState<string | null>(null);
  const archivedReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchRooms(client, signal, { archived: "true" }), [client]),
    (result) => {
      if (result.ok) {
        setArchivedError(null);
        setArchivedRooms(result.value.rooms);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setArchivedError(failureText(result.failure));
    },
    showArchived,
  );

  // #425: the Collections the person sees, for the tree of Library. A failed reading leaves the tree as it was.
  const [collections, setCollections] = useState<Array<{ id: string; name: string }> | null>(null);
  const collectionsReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollections(client, signal), [client]),
    (result) => {
      if (result.ok) setCollections(result.value.collections.map(({ id, name }) => ({ id, name })));
      else if (result.failure === "unauthenticated") onSignedOut();
    },
    false,
  );
  const loadCollections = collectionsReading.load;
  // Read again at each address of Library, so a Collection created, renamed or removed shows in the tree. The list of
  // Collections reads them itself and tells the tree, without a second reading.
  useEffect(() => {
    const shown = routeOf(path);
    if (libraryPageOf(shown) !== null && shown.kind !== "collections") void loadCollections();
  }, [path, loadCollections]);
  const listCollections = useCallback(
    (listed: Array<{ id: string; name: string }>) => setCollections(listed.map(({ id, name }) => ({ id, name }))),
    [],
  );

  useEffect(() => realtime.onAttention(() => void loadRooms()), [realtime, loadRooms]);
  // ADR-0070: notices before the subscription are lost, including between the initial list and the first ready.
  useEffect(
    () =>
      realtime.onStatus((status) => {
        if (status === "open") void loadRooms();
      }),
    [realtime, loadRooms],
  );

  // #496: the person's other tabs tell the reads the API took; the list they changed is read again here.
  useEffect(() => {
    const channel = openReadChannel(user.id, workspace.id, () => void loadRooms());
    readChannel.current = channel;
    return () => {
      readChannel.current = null;
      channel.close();
    };
  }, [user.id, workspace.id, loadRooms]);

  // #17: the "@" of a mention comes live only through the connection of an open Room. The home screen opens none
  // (#122): while no Room is open, the list is read again every LIST_POLL_MS. #310: neither does a Room without access,
  // whose stream ended; the list is how the person learns their access is back (#3, P5). #496: coming back to the tab
  // reads it again in any case, since a stream tells mentions but not the reads of the person's other tabs or devices.
  const listWithoutStream = roomId === null || roomSuspended;
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void loadRooms();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = listWithoutStream ? setInterval(refresh, LIST_POLL_MS) : undefined;
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [listWithoutStream, loadRooms]);

  const roomReading = useReadRetry(
    useCallback(
      async (signal: AbortSignal) => {
        // A new address clears the old Room while this reading is on its way.
        void roomReads;
        if (roomId === null) return null;
        setRoom({ kind: "loading", roomId });
        const initial = initialOpening;
        const opening = conversationOpen
          ? startConversationOpening(client, roomId, user, signal)
          : initial?.roomId === roomId && !initial.controller.signal.aborted
            ? initial
            : startRoomOpening(client, roomId, signal);
        signal.addEventListener("abort", () => opening.controller.abort(), { once: true });
        const result = await opening.room;
        // ADR-0086: the address of a Room typed for a conversation of the person's goes to the conversation's address;
        // the Room's answer does not say its kind, only `/conversations/:id` tells, and only what looks like one asks.
        if (!conversationOpen && result.ok && mayBeConversation(result.value, user.id)) {
          const conversation = await fetchConversation(client, roomId, signal);
          if (conversation.ok) return { moved: conversationPath(roomId) };
        }
        return { result, history: opening.history };
      },
      [client, roomId, roomReads, initialOpening, conversationOpen, user],
    ),
    (answer) => {
      if (answer === null || roomId === null) return;
      if (answer.moved !== undefined) {
        // Stryker disable next-line StringLiteral: History's legacy second argument is unused by the HTML Standard.
        window.history.replaceState(null, "", answer.moved);
        setPath(answer.moved);
        return;
      }
      const { result, history } = answer;
      if (route.kind === "home" && !result.ok && result.failure === "unauthenticated") {
        onSignedOut();
        return;
      }
      // #108: an Owner can read a Room without belonging to it; only active membership reopens it from home.
      if (
        route.kind === "home" &&
        (!result.ok || !result.value.members.some((member) => member.userId === user.id && member.status === "active"))
      ) {
        setReopening(null);
        setRoom(null);
        return;
      }
      if (result.ok) {
        if (route.kind === "home") {
          const next = roomPath(result.value.id);
          window.history.replaceState(null, "", next);
          setPath(next);
          setReopening(null);
        }
        if (!conversationOpen) rememberLastRoom(user.id, workspace.id, result.value.id);
        setRoom({ kind: "loaded", room: result.value, history });
      } else if (result.failure === "not_found") setRoom({ kind: "not-found", roomId });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRoom({ kind: "failed", roomId, message: failureText(result.failure) });
    },
    roomId !== null && !roomSuspended,
  );
  useEffect(() => {
    if (roomId === null || roomSuspended) setRoom(null);
    if (roomSuspended) setReopening(null);
  }, [roomId, roomSuspended]);

  // The notice of a stream that ended is about that opening only: another Room, or this one opened again, goes without it.
  useEffect(() => {
    setLostWhileOpen((lost) => (lost?.roomId === roomId ? lost : null));
    setTrying((tried) => (tried?.roomId === roomId ? tried : null));
  }, [roomId]);

  // #431: a page with unsaved changes (the agent's editor) may hold a move inside Work until the person decides.
  const leaveGuard = useRef<((next: string) => boolean) | null>(null);
  const guardLeave = useCallback((guard: ((next: string) => boolean) | null) => {
    leaveGuard.current = guard;
  }, []);

  function go(next: string) {
    if (leaveGuard.current && !leaveGuard.current(next)) return;
    dismiss();
    window.history.pushState(null, "", next);
    showPath(next);
  }

  const openRoom = (id: string) => {
    if (id === roomId && room?.kind === "failed") void roomReading.retry();
    go(roomPath(id));
  };

  async function addRoom(name: string): Promise<string | null> {
    const result = await createRoom(client, name);
    if (result.ok) {
      membership.current.set(result.value.id, { member: true, at: ++clock.current });
      // The new Room has the most recent activity, so it goes first, as the API would list it.
      setRooms((listed) => [
        { id: result.value.id, name: result.value.name, mentioned: false, access: "member" },
        ...(listed ?? []).filter((other) => other.id !== result.value.id),
      ]);
      openRoom(result.value.id);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return "Couldn't create the Room. Try again; your text is kept.";
  }

  /**
   * #649: "Try it in a Room": the Room "Test <agent>" with the agent in it, opened with the composer mentioning it.
   * The person's Room of that name is used again, so trying again after a failure never makes a second one. Resolves
   * with what to show in the editor when no Room could be opened, or `null`.
   */
  async function tryAgent(agent: { id: string; name: string }): Promise<string | null> {
    const name = `Test ${agent.name}`;
    let roomId = rooms?.find((listed) => listed.name === name && listed.access === "member")?.id;
    if (roomId === undefined) {
      const created = await createRoom(client, name);
      if (!created.ok) {
        if (created.failure === "unauthenticated") {
          onSignedOut();
          return null;
        }
        return created.failure === "refused" ? created.message : "Couldn't create the Room. Try again.";
      }
      roomId = created.value.id;
      membership.current.set(roomId, { member: true, at: ++clock.current });
      setRooms((listed) => [
        { id: created.value.id, name: created.value.name, mentioned: false, access: "member" },
        ...(listed ?? []).filter((other) => other.id !== created.value.id),
      ]);
    }
    const added = await addRoomAgent(client, roomId, { eventId: crypto.randomUUID(), agentId: agent.id });
    if (!added.ok && added.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    // Already in the Room from an earlier try: that is the Room ready to use.
    const ready = added.ok || (added.failure === "refused" && added.code === "already_a_member");
    setTrying({ roomId, agent, failed: !ready });
    openRoom(roomId);
    return null;
  }

  /**
   * The Room leaves the person's list: they left it or were taken out of it (`leftRoom`), or it was archived (#441). A
   * list asked before does not bring it back.
   */
  function dropRoom(id: string) {
    membership.current.set(id, { member: false, at: ++clock.current });
    setRooms((listed) => listed?.filter((other) => other.id !== id) ?? null);
  }

  /**
   * The person left the Room or was taken out of it: its address reads "Room not found". An Owner reads every Room
   * (#21), so for them the Room is read again: read-only now, or not found if they also lost the role.
   */
  function leftRoom(id: string) {
    dropRoom(id);
    if (workspace.role === "owner") {
      setRoomReads((reads) => reads + 1);
      return;
    }
    setRoom((current) =>
      current?.kind === "loaded" && current.room.id === id ? { kind: "not-found", roomId: id } : current,
    );
  }

  /**
   * #310: the stream of the open Room ended because the person was suspended in it (#3, P5). The conversation goes at
   * once, with nothing kept of it in this tab, not even what they wrote and was not sent; the Room stays in the list,
   * without access, and a list asked before does not give it back.
   */
  function lostAccess(id: string, name: string) {
    suspension.current.set(id, ++clock.current);
    forgetOutbox(client, id);
    setLostWhileOpen({ roomId: id, name });
    setRooms(
      (listed) =>
        listed?.map(
          (other): ListedRoom => (other.id === id ? { ...other, mentioned: false, access: "suspended" } : other),
        ) ?? null,
    );
  }

  /**
   * An Owner joined the Room they were reading (#21), here or in another tab: it joins their Rooms, first, as one just
   * created, and a list asked before does not take it out.
   */
  function joinedRoom(joined: { id: string; name: string }) {
    membership.current.set(joined.id, { member: true, at: ++clock.current });
    // Nobody could mention them before they joined (#17): the Room comes without the "@".
    const listed: ListedRoom = { id: joined.id, name: joined.name, mentioned: false, access: "member" };
    setRooms((current) => [listed, ...(current ?? []).filter((other) => other.id !== joined.id)]);
  }

  /**
   * #441: the open Room was archived, or restored, here or by someone else: it leaves the person's Rooms for Archived,
   * or comes back, at once. A list asked for before does not put it back, nor take it out (`membership`).
   */
  function archivedRoom(id: string, name: string, archived: boolean) {
    if (archived) dropRoom(id);
    else joinedRoom({ id, name });
    // The filter "Archived" reads its list again, shown or not.
    void archivedReading.load();
  }

  /** The open Room was renamed (#115): the list shows the new name at once. */
  function renamedRoom(id: string, name: string) {
    setRooms((listed) => listed?.map((other) => (other.id === id ? { ...other, name } : other)) ?? null);
  }

  // #801: what was written on the home, until the conversation it started opens and sends it.
  const firstMessages = useRef<{ roomId: string; messages: FirstMessage[] } | null>(null);
  const takeFirstMessages = useCallback(
    () => {
      const first = firstMessages.current;
      if (first === null || first.roomId !== openRoomId.current) return [];
      firstMessages.current = null;
      return first.messages;
    },
    // Stryker disable next-line ArrayDeclaration: an empty list and a constant string list both keep this callback stable.
    [],
  );

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  // #121: under the header of every area, in the page flow.
  const banner = connection.state && <ConnectionBanner state={connection.state} onTryNow={connection.tryNow} />;

  const notFound =
    route.kind === "room-not-found" ||
    route.kind === "conversation-not-found" ||
    (room?.kind === "not-found" && !roomSuspended);
  const conversationNotFound = route.kind === "conversation-not-found" || conversationOpen;
  const conversationShown = conversationOpen ? history.conversations?.find(({ id }) => id === roomId) : undefined;
  const libraryPage = libraryPageOf(route);
  const library = libraryPage !== null;
  // #471: the reading of the Room the address names has answered; until then, its shell stands in for it.
  const answered =
    room !== null && room.kind !== "loading" && (room.kind === "loaded" ? room.room.id : room.roomId) === roomId;
  const readingId = !roomSuspended && !answered ? roomId : null;

  const newRoom = (variant: "default" | "outline") => (
    <Button variant={variant} onClick={() => setCreatingRoom(true)}>
      New room
    </Button>
  );

  return (
    <SidebarProvider className="min-h-svh">
      <WorkShortcuts
        onSearch={focusWorkSearch}
        onNewRoom={() => setCreatingRoom(true)}
        searchAvailable={managePage === null}
      />
      {/* Before the sidebar, so it is the first Tab; only with a Room open is there a conversation to skip to. */}
      {room?.kind === "loaded" && !roomSuspended && (
        <SkipLink targetId={CONVERSATION_ID}>Skip to conversation</SkipLink>
      )}
      <AppSidebar
        path={path}
        {...(personalChat && {
          personalChat: {
            start: <NewConversationItem active={chatHome} onOpen={() => go(NEW_CONVERSATION_PATH)} />,
            history: (
              <ConversationList
                history={history}
                selectedId={conversationOpen ? roomId : null}
                onOpen={(id) => {
                  if (room?.kind === "failed" && id === roomId) void roomReading.retry();
                  go(conversationPath(id));
                }}
                onDeleted={() => go(NEW_CONVERSATION_PATH)}
              />
            ),
          },
        })}
        {...(managePage === null
          ? { area: library ? ("library" as const) : ("work" as const) }
          : {
              area: "manage" as const,
              page: managePage.page,
              onOpenMembers: () => go(PEOPLE_PATH),
              onOpenAllRooms: () => go(ALL_ROOMS_PATH),
              onOpenRuns: () => go(RUNS_PATH),
            })}
        search={{
          field: <WorkSearchField value={search.query} onChange={search.setQuery} />,
          results: search.active ? (
            <WorkSearchResults
              results={search.results}
              query={search.query}
              onOpenRoom={(id) => {
                search.setQuery("");
                openRoom(id);
              }}
            />
          ) : null,
        }}
        library={
          library
            ? {
                page: libraryPage,
                onOpenAgents: () => go(AGENTS_PATH),
                onOpenConnections: () => go(CONNECTIONS_PATH),
                onOpenCollections: () => go(COLLECTIONS_PATH),
                onOpenTools: () => go(TOOLS_PATH),
                onOpenSkills: () => go(SKILLS_PATH),
                collections,
                collectionId:
                  route.kind === "collection" || route.kind === "edit-collection" ? route.collectionId : null,
                onOpenCollection: (id) => go(collectionPath(id)),
              }
            : undefined
        }
        onOpenManage={() => go(PEOPLE_PATH)}
        onOpenAccounts={() => go(ACCOUNTS_PATH)}
        user={user}
        workspace={workspace}
        rooms={showArchived ? archivedRooms : rooms}
        roomsError={showArchived ? archivedError : roomsError}
        onRetryRooms={showArchived ? archivedReading.retry : roomsReading.retry}
        roomsPending={showArchived ? archivedReading.pending : roomsReading.pending}
        archivedRooms={{ shown: showArchived, onToggle: () => setShowArchived((shown) => !shown) }}
        selectedRoomId={route.kind === "room" ? roomId : null}
        onOpenRoom={openRoom}
        onOpenLibrary={() => go(AGENTS_PATH)}
        onOpenWork={() => go("/")}
        onNewRoom={() => setCreatingRoom(true)}
        onSignOut={signOut}
        signingOut={signingOut}
        signOutError={signOutError}
      />
      <main ref={main} className="min-w-0 flex-1 bg-background">
        {/* #497: always on the page, so a screen reader announces the access lost with the Room open; the Room's name
            only, never anything of its conversation. */}
        <p role="status" className="sr-only">
          {roomSuspended && lostWhileOpen?.roomId === roomId
            ? `You no longer have access to ${lostWhileOpen.name}.`
            : ""}
        </p>
        {readingId !== null && (
          <RoomShell
            key={readingId}
            roomName={conversationOpen ? (conversationShown?.title ?? "") : (listedRoom?.name ?? "")}
            since={openedAt}
            member={conversationOpen || listedRoom?.access === "member"}
            banner={banner}
            personal={conversationOpen}
          />
        )}
        {roomSuspended && (
          <RoomNoAccess
            roomName={listedRoom?.name ?? lostWhileOpen?.name ?? ""}
            changedWhileOpen={lostWhileOpen !== null && lostWhileOpen.roomId === roomId}
            banner={banner}
          />
        )}
        {room?.kind === "loaded" && answered && !roomSuspended && (
          <RoomView
            key={`${room.room.id}:${roomReads}`}
            client={client}
            navigate={navigate}
            realtime={realtime}
            room={room.room}
            initialHistory={room.history}
            openedAt={openedAt}
            workspaceName={workspace.name}
            user={user}
            failureText={failureText}
            onSignedOut={onSignedOut}
            onRemoved={() =>
              // Only its owner reads a conversation, so its stream ending means it is gone, for them too (ADR-0086).
              conversationOpen ? setRoom({ kind: "not-found", roomId: room.room.id }) : leftRoom(room.room.id)
            }
            personal={
              conversationOpen
                ? {
                    title: conversationShown
                      ? (conversationShown.title ?? UNTITLED_CONVERSATION)
                      : room.room.name || UNTITLED_CONVERSATION,
                    takeFirstMessages,
                  }
                : undefined
            }
            {...(!conversationOpen && {
              onSuspended: () => lostAccess(room.room.id, room.room.name),
              onJoined: (name: string) => joinedRoom({ ...room.room, name }),
              onRenamed: (name: string) => renamedRoom(room.room.id, name),
              onArchived: (archived: boolean, name: string) => archivedRoom(room.room.id, name, archived),
              // #17: the Room seen up to `seq` clears its "@", here and, through the API, on the next reading.
              onSeen: (seq: number, keepalive?: boolean) => seen(room.room.id, seq, keepalive),
            })}
            onCreateAgent={() => go(NEW_AGENT_PATH)}
            onOpenAgents={() => go(AGENTS_PATH)}
            onOpenTools={() => go(TOOLS_PATH)}
            onOpenRun={(runId) => go(runPath(runId))}
            onEditAgent={(agentId) => go(editAgentPath(agentId))}
            initialMention={
              trying?.roomId === room.room.id && !trying.failed ? { type: "agent", ...trying.agent } : undefined
            }
            banner={
              trying?.roomId === room.room.id && trying.failed ? (
                <>
                  {banner}
                  <Notice>{`Couldn't add ${trying.agent.name} to this Room. Go back to ${trying.agent.name} and choose Try it in a Room again.`}</Notice>
                </>
              ) : (
                banner
              )
            }
          />
        )}
        {library && (
          <Suspense fallback={<AreaLoading className="m-7 h-13 animate-pulse rounded-md bg-muted" />}>
            <LibraryArea
              route={route}
              user={user}
              workspace={workspace}
              client={client}
              failureText={failureText}
              onSignedOut={onSignedOut}
              navigate={navigate}
              providerReturn={providerReturn}
              toolReturn={toolReturn}
              go={go}
              guardLeave={guardLeave}
              onTryAgent={tryAgent}
              onCollectionsListed={listCollections}
              banner={banner}
            />
          </Suspense>
        )}
        {managePage !== null && (
          <ManageArea
            page={managePage}
            client={client}
            user={user}
            workspace={workspace}
            failureText={failureText}
            onSignedOut={onSignedOut}
            banner={banner}
            go={go}
            onOwnAccessChanged={() => {
              go("/");
              onSessionChanged();
            }}
            onRoomArchived={(archived) => archivedRoom(archived.id, archived.name, true)}
          />
        )}
        {chatHome && (
          <ConversationHome
            client={client}
            user={user}
            banner={banner}
            failureText={failureText}
            onSignedOut={onSignedOut}
            firstAgent={<FirstAgentButton client={client} onCreate={() => go(NEW_AGENT_PATH)} />}
            onStarted={(conversation, messages) => {
              firstMessages.current = { roomId: conversation.id, messages };
              history.add(conversation);
              go(conversationPath(conversation.id));
            }}
          />
        )}
        {!library &&
          managePage === null &&
          !chatHome &&
          !roomSuspended &&
          (room === null || notFound || room.kind === "failed") && (
            <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
              <WorkHeader context="Work" title="Work" />
              {banner}
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
                {notFound &&
                  (conversationNotFound ? (
                    <WorkEmptyState
                      icon={LockKeyhole}
                      title="Conversation not found"
                      description="This conversation doesn't exist or isn't yours."
                    />
                  ) : (
                    <WorkEmptyState
                      icon={LockKeyhole}
                      title="Room not found"
                      description="This Room doesn't exist or you don't have access to it. If someone sent you a link, ask a Room admin to add you."
                    />
                  ))}
                {room?.kind === "failed" && (
                  <LoadError message={room.message} pending={roomReading.pending} onRetry={roomReading.retry} />
                )}
                {route.kind === "home" && rooms?.length === 0 && (
                  <WorkEmptyState
                    icon={MessageSquare}
                    title="No Rooms yet"
                    description="Rooms are where people and agents work on one topic together. Start one, or ask a Room admin to add you."
                  >
                    {newRoom("default")}
                    <FirstAgentButton client={client} onCreate={() => go(NEW_AGENT_PATH)} />
                  </WorkEmptyState>
                )}
                {route.kind === "home" && rooms !== null && rooms.length > 0 && reopening === null && (
                  <WorkEmptyState
                    icon={Hash}
                    title="Choose a Room"
                    description="Pick a Room from the list to continue, or start a new one."
                  >
                    {newRoom("outline")}
                    <FirstAgentButton client={client} onCreate={() => go(NEW_AGENT_PATH)} />
                  </WorkEmptyState>
                )}
              </div>
            </div>
          )}
      </main>
      <NewRoomDialog open={creatingRoom} onClose={() => setCreatingRoom(false)} onCreate={addRoom} />
    </SidebarProvider>
  );
}

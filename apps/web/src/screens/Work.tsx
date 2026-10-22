import type { MeResponse, RoomListResponse, RoomResponse } from "@agora/contracts";
import { Hash, LockKeyhole, MessageSquare } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { AgentCatalog } from "@/components/agora/agent-catalog.tsx";
import { AppSidebar } from "@/components/agora/app-sidebar.tsx";
import { CollectionEditor } from "@/components/agora/collection-editor.tsx";
import { CollectionList } from "@/components/agora/collection-list.tsx";
import { CollectionPage } from "@/components/agora/collection-page.tsx";
import { ConnectionBanner } from "@/components/agora/connection-banner.tsx";
import { ConnectionList } from "@/components/agora/connection-list.tsx";
import { ConnectionNotFound, ConnectionPage } from "@/components/agora/connection-page.tsx";
import { FilesPage } from "@/components/agora/files-page.tsx";
import { NewRoomDialog } from "@/components/agora/new-room-dialog.tsx";
import { CONVERSATION_ID } from "@/components/agora/room-conversation.tsx";
import { RoomView } from "@/components/agora/room-view.tsx";
import { SkipLink } from "@/components/agora/skip-link.tsx";
import { WorkEmptyState } from "@/components/agora/work-empty-state.tsx";
import { WorkHeader } from "@/components/agora/work-header.tsx";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useConnectionBanner } from "@/hooks/use-connection-banner.ts";
import { type ApiClient, type ApiFailure, createRoom, fetchRoom, fetchRooms, markRoomRead } from "@/lib/api.ts";
import { forgetAttempt, type ProviderReturn, providerReturnOf, readAttempt } from "@/lib/connections.ts";
import { readLastRoom, rememberLastRoom } from "@/lib/last-room.ts";
import type { Realtime } from "@/lib/realtime.ts";
import {
  AGENTS_PATH,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  collectionPath,
  connectionPath,
  FILES_PATH,
  roomPath,
  routeOf,
} from "@/lib/route.ts";

type Props = {
  client: ApiClient;
  realtime: Realtime;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  /** The address the page was opened at; a Room's address opens that Room. */
  initialPath: string;
  /** The query of that address: on Library → Connections, the provider's return (#247). */
  initialSearch: string;
  /** Leaves the web for a provider's authorization (#257). */
  navigate: (url: string) => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  /** The session ended while the page was open. */
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  /** Manage → Members, for an Owner. */
  onOpenManage: () => void;
};

// How often the list of Rooms is read again while no Room is open (#17).
const LIST_POLL_MS = 30_000;

// pen.dev: Navigation / AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

/** Where the provider's return lands: a reconnection on its Connection, anything else on the list. */
function landingOf(providerReturn: ProviderReturn): string {
  if (providerReturn.kind === "reconnected") return connectionPath(providerReturn.connectionId);
  if (providerReturn.kind === "error" && providerReturn.attempt?.connectionId) {
    return connectionPath(providerReturn.attempt.connectionId);
  }
  return CONNECTIONS_PATH;
}

type RoomState =
  | { kind: "loading"; roomId: string }
  | { kind: "loaded"; room: RoomResponse }
  | { kind: "not-found"; roomId: string }
  | { kind: "failed"; roomId: string; message: string };

/** Work: the sidebar with the person's Rooms and, in the center, the Room the address points to. */
export function Work({
  client,
  realtime,
  user,
  workspace,
  initialPath,
  initialSearch,
  navigate,
  failureText,
  onSignedOut,
  onSignOut,
  onOpenManage,
}: Props) {
  // #247: the provider sends the browser back to Library → Connections with what happened in the query. It is read
  // once, with where the person had gone (`readAttempt`); a reconnection lands on its Connection, reconnected or
  // refused (#255), and the query leaves the address so a reload does not repeat it.
  const [providerReturn, setProviderReturn] = useState(() =>
    routeOf(initialPath).kind === "connections" ? providerReturnOf(initialSearch, readAttempt()) : null,
  );
  const [path, setPath] = useState(() => (providerReturn === null ? initialPath : landingOf(providerReturn)));
  const [rooms, setRooms] = useState<RoomListResponse["rooms"] | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  // Bumped to read the open Room again from the API: an Owner who left it goes back to reading it (#21).
  const [roomReads, setRoomReads] = useState(0);
  // Here, not in the Room: outside one the band still shows the browser being offline. Another Room opens a new
  // connection, so the count of a drop starts over with it, as when the page opens (#121, Connecting).
  const connection = useConnectionBanner(realtime);
  const route = routeOf(path);
  const roomId = route.kind === "room" ? route.roomId : null;
  // Founder's decision (#108): Work opens the last Room opened, while the person is still a member of it.
  const lastRoomId = readLastRoom(user.id, workspace.id);
  const reopen = route.kind === "home" && rooms?.some((listed) => listed.id === lastRoomId) ? lastRoomId : null;

  /** Sets the "@" of a Room in the list (#17). Only the state setter inside: stable for the effects that call it. */
  const markMentioned = useCallback(
    (id: string, mentioned: boolean) =>
      setRooms((listed) => listed?.map((other) => (other.id === id ? { ...other, mentioned } : other)) ?? null),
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
  /** The list the API answered for a request made at `askedAt`, with the changes it could not know yet. */
  const fromList = useCallback(
    (listed: RoomListResponse["rooms"], askedAt: number, shown: RoomListResponse["rooms"]) => {
      const after = (at: number | null | undefined) => at !== undefined && (at === null || at > askedAt);
      const changedSince = (id: string, member: boolean) => {
        const fact = membership.current.get(id);
        return fact?.member === member && after(fact.at);
      };
      const fresh = listed
        .filter((other) => !changedSince(other.id, false))
        .map((other) => {
          const fact = known.current.get(other.id);
          return fact && after(fact.at) ? { ...other, mentioned: fact.mentioned } : other;
        });
      // A Room created or joined since is newer than the list: it stays first, as it was put there. One left since
      // stays out.
      const addedSince = shown.filter(
        (other) => changedSince(other.id, true) && !fresh.some((listedRoom) => listedRoom.id === other.id),
      );
      return [...addedSince, ...fresh];
    },
    [],
  );
  const seen = useCallback(
    async (id: string, seq: number) => {
      const reading = { mentioned: false, at: null };
      known.current.set(id, reading);
      markMentioned(id, false);
      const told = await markRoomRead(client, id, seq);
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

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const returned = useRef(providerReturn !== null);
  useEffect(() => {
    if (!returned.current) return;
    returned.current = false;
    forgetAttempt();
    window.history.replaceState(null, "", path);
  }, [path]);

  useEffect(() => {
    if (reopen === null) return;
    const next = roomPath(reopen);
    window.history.replaceState(null, "", next);
    setPath(next);
  }, [reopen]);

  // Answers can arrive out of order: only the latest asked is shown.
  const asked = useRef(0);
  const listShown = useRef(false);
  const loadRooms = useCallback(async () => {
    const ask = ++asked.current;
    const askedAt = clock.current;
    const result = await fetchRooms(client);
    if (ask !== asked.current) return;
    if (result.ok) {
      listShown.current = true;
      setRoomsError(null);
      setRooms((shown) => fromList(result.value.rooms, askedAt, shown ?? []));
    } else if (result.failure === "unauthenticated") onSignedOut();
    // A list already on screen stays as it is until the next reading.
    else if (!listShown.current) setRoomsError(failureText(result.failure));
  }, [client, failureText, onSignedOut, fromList]);

  useEffect(() => {
    void loadRooms();
    // Unmounted: an answer still on its way is not shown.
    return () => {
      asked.current += 1;
    };
  }, [loadRooms]);

  // #17: the "@" of a mention comes live only through the connection of an open Room. The home screen opens none
  // (#122): while no Room is open, the list is read again when the tab comes back and every LIST_POLL_MS.
  useEffect(() => {
    if (roomId !== null) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void loadRooms();
    };
    const timer = setInterval(refresh, LIST_POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [roomId, loadRooms]);

  useEffect(() => {
    if (roomId === null) {
      setRoom(null);
      return;
    }
    let current = true;
    setRoom({ kind: "loading", roomId });
    void fetchRoom(client, roomId).then((result) => {
      if (!current) return;
      if (result.ok) {
        rememberLastRoom(user.id, workspace.id, result.value.id);
        setRoom({ kind: "loaded", room: result.value });
      } else if (result.failure === "not_found") setRoom({ kind: "not-found", roomId });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRoom({ kind: "failed", roomId, message: failureText(result.failure) });
    });
    return () => {
      current = false;
    };
  }, [client, roomId, user.id, workspace.id, failureText, onSignedOut, roomReads]);

  function go(next: string) {
    // What the provider's return said belongs to the page it landed on.
    setProviderReturn(null);
    window.history.pushState(null, "", next);
    setPath(next);
  }

  const openRoom = (id: string) => go(roomPath(id));

  async function addRoom(name: string): Promise<string | null> {
    const result = await createRoom(client, name);
    if (result.ok) {
      membership.current.set(result.value.id, { member: true, at: ++clock.current });
      // The new Room has the most recent activity, so it goes first, as the API would list it.
      setRooms((listed) => [
        { ...result.value, mentioned: false },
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
   * The person left the Room or was taken out of it: it leaves the list, and its address reads "Room not found". An
   * Owner reads every Room (#21), so for them the Room is read again: read-only now, or not found if they also lost the
   * role. A list asked before does not bring it back.
   */
  function leftRoom(id: string) {
    membership.current.set(id, { member: false, at: ++clock.current });
    setRooms((listed) => listed?.filter((other) => other.id !== id) ?? null);
    if (workspace.role === "owner") {
      setRoomReads((reads) => reads + 1);
      return;
    }
    setRoom((current) =>
      current?.kind === "loaded" && current.room.id === id ? { kind: "not-found", roomId: id } : current,
    );
  }

  /**
   * An Owner joined the Room they were reading (#21), here or in another tab: it joins their Rooms, first, as one just
   * created, and a list asked before does not take it out.
   */
  function joinedRoom(joined: RoomResponse) {
    membership.current.set(joined.id, { member: true, at: ++clock.current });
    // Nobody could mention them before they joined (#17): the Room comes without the "@".
    const listed = { id: joined.id, name: joined.name, createdAt: joined.createdAt, mentioned: false };
    setRooms((current) => [listed, ...(current ?? []).filter((other) => other.id !== joined.id)]);
  }

  /** The open Room was renamed (#115): the list shows the new name at once. */
  function renamedRoom(id: string, name: string) {
    setRooms((listed) => listed?.map((other) => (other.id === id ? { ...other, name } : other)) ?? null);
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  // #121: under the header of every area, in the page flow.
  const banner = connection.state && <ConnectionBanner state={connection.state} onTryNow={connection.tryNow} />;

  // `null` outside Collections, which is how `library` below knows the area is open. The `key`s remount the page and the
  // editor when the address names another Collection, so nothing read for the one before stays on screen.
  const collectionsPage = (() => {
    const common = { client, failureText, onSignedOut, banner };
    switch (route.kind) {
      case "collections":
        return (
          <CollectionList
            {...common}
            onOpen={(id) => go(collectionPath(id))}
            onNew={() => go(`${COLLECTIONS_PATH}/new`)}
            onEdit={(id) => go(`${collectionPath(id)}/edit`)}
          />
        );
      case "new-collection":
        return (
          <CollectionEditor
            {...common}
            collectionId={null}
            onCancel={() => go(COLLECTIONS_PATH)}
            onSaved={(id) => go(collectionPath(id))}
          />
        );
      case "edit-collection":
        return (
          <CollectionEditor
            key={route.collectionId}
            {...common}
            collectionId={route.collectionId}
            onCancel={() => go(collectionPath(route.collectionId))}
            onSaved={(id) => go(collectionPath(id))}
          />
        );
      case "collection":
        return (
          <CollectionPage
            key={route.collectionId}
            {...common}
            collectionId={route.collectionId}
            onBack={() => go(COLLECTIONS_PATH)}
            onEdit={() => go(`${collectionPath(route.collectionId)}/edit`)}
            onRemoved={() => go(COLLECTIONS_PATH)}
          />
        );
      default:
        return null;
    }
  })();
  // `null` outside Connections (#257), as `collectionsPage`. Only an Owner manages them: to anyone else every address
  // of Connections reads "Page not found", as a Connection that does not exist (design/240-library-connections, 6).
  const connectionsPage = (() => {
    const common = { client, failureText, onSignedOut, banner };
    const ofConnections = route.kind === "connections" || route.kind === "files" || route.kind === "connection";
    if (ofConnections && workspace.role !== "owner") {
      return (
        <ConnectionNotFound
          action={
            <Button variant="outline" onClick={() => go(AGENTS_PATH)}>
              Go to Agents
            </Button>
          }
        />
      );
    }
    switch (route.kind) {
      case "connections":
        return (
          <ConnectionList
            {...common}
            navigate={navigate}
            providerReturn={providerReturn}
            onOpenConnection={(id) => go(connectionPath(id))}
            onOpenFiles={() => go(FILES_PATH)}
          />
        );
      case "files":
        return <FilesPage {...common} onBack={() => go(CONNECTIONS_PATH)} />;
      case "connection":
        return (
          <ConnectionPage
            key={route.connectionId}
            {...common}
            connectionId={route.connectionId}
            navigate={navigate}
            providerReturn={providerReturn}
            onBack={() => go(CONNECTIONS_PATH)}
          />
        );
      default:
        return null;
    }
  })();
  const notFound = route.kind === "room-not-found" || room?.kind === "not-found";
  const library = route.kind === "agents" || collectionsPage !== null || connectionsPage !== null;
  const newRoom = (variant: "default" | "outline") => (
    <Button variant={variant} onClick={() => setCreatingRoom(true)}>
      New room
    </Button>
  );

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      {/* Before the sidebar, so it is the first Tab; only with a Room open is there a conversation to skip to. */}
      {room?.kind === "loaded" && <SkipLink targetId={CONVERSATION_ID}>Skip to conversation</SkipLink>}
      <AppSidebar
        area={library ? "library" : "work"}
        library={
          library
            ? {
                page: route.kind === "agents" ? "agents" : connectionsPage !== null ? "connections" : "collections",
                onOpenAgents: () => go(AGENTS_PATH),
                onOpenConnections: () => go(CONNECTIONS_PATH),
                onOpenCollections: () => go(COLLECTIONS_PATH),
              }
            : undefined
        }
        onOpenManage={onOpenManage}
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={roomsError}
        selectedRoomId={roomId}
        onOpenRoom={openRoom}
        onOpenLibrary={() => go(AGENTS_PATH)}
        onOpenWork={() => go("/")}
        onNewRoom={() => setCreatingRoom(true)}
        onSignOut={signOut}
        signingOut={signingOut}
        signOutError={signOutError}
      />
      <main className="min-w-0 flex-1 bg-background">
        {room?.kind === "loading" && <Skeleton className="m-7 h-13" />}
        {room?.kind === "loaded" && (
          <RoomView
            key={`${room.room.id}:${roomReads}`}
            client={client}
            realtime={realtime}
            room={room.room}
            workspaceName={workspace.name}
            user={user}
            failureText={failureText}
            onSignedOut={onSignedOut}
            onRemoved={() => leftRoom(room.room.id)}
            onJoined={() => joinedRoom(room.room)}
            onRenamed={(name) => renamedRoom(room.room.id, name)}
            // #17: the Room seen up to `seq` clears its "@", here and, through the API, on the next reading.
            onSeen={(seq) => seen(room.room.id, seq)}
            banner={banner}
          />
        )}
        {route.kind === "agents" && (
          <AgentCatalog client={client} failureText={failureText} onSignedOut={onSignedOut} banner={banner} />
        )}
        {collectionsPage}
        {connectionsPage}
        {!library && (room === null || notFound || room.kind === "failed") && (
          <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
            <WorkHeader context="Work" title="Work" />
            {banner}
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
              {notFound && (
                <WorkEmptyState
                  icon={LockKeyhole}
                  title="Room not found"
                  description="This Room doesn't exist or you don't have access to it. If someone sent you a link, ask a Room admin to add you."
                />
              )}
              {room?.kind === "failed" && <p role="alert">{room.message}</p>}
              {route.kind === "home" && rooms?.length === 0 && (
                <WorkEmptyState
                  icon={MessageSquare}
                  title="No Rooms yet"
                  description="Rooms are where people and agents work on one topic together. Start one, or ask a Room admin to add you."
                >
                  {newRoom("default")}
                </WorkEmptyState>
              )}
              {route.kind === "home" && rooms !== null && rooms.length > 0 && reopen === null && (
                <WorkEmptyState
                  icon={Hash}
                  title="Choose a Room"
                  description="Pick a Room from the list to continue, or start a new one."
                >
                  {newRoom("outline")}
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

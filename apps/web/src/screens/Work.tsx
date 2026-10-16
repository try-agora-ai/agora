import type { MeResponse, RoomListResponse, RoomResponse } from "@agora/contracts";
import { Hash, LockKeyhole, MessageSquare } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { AgentCatalog } from "@/components/agora/agent-catalog.tsx";
import { ConnectionBanner } from "@/components/agora/connection-banner.tsx";
import { NewRoomDialog } from "@/components/agora/new-room-dialog.tsx";
import { RoomView } from "@/components/agora/room-view.tsx";
import { WorkEmptyState } from "@/components/agora/work-empty-state.tsx";
import { WorkHeader } from "@/components/agora/work-header.tsx";
import { WorkSidebar } from "@/components/agora/work-sidebar.tsx";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useConnectionBanner } from "@/hooks/use-connection-banner.ts";
import { type ApiClient, type ApiFailure, createRoom, fetchRoom, fetchRooms, markRoomRead } from "@/lib/api.ts";
import { readLastRoom, rememberLastRoom } from "@/lib/last-room.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { AGENTS_PATH, roomPath, routeOf } from "@/lib/route.ts";

type Props = {
  client: ApiClient;
  realtime: Realtime;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  /** The address the page was opened at; a Room's address opens that Room. */
  initialPath: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  /** The session ended while the page was open. */
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  /** Manage → Members, for an Owner. */
  onOpenManage: () => void;
};

// Figma: the AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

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
  failureText,
  onSignedOut,
  onSignOut,
  onOpenManage,
}: Props) {
  const [path, setPath] = useState(initialPath);
  const [rooms, setRooms] = useState<RoomListResponse["rooms"] | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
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

  // #17: the reads of this tab, by Room. `pending` until the API took it; then the tick of `clock` at which it did. A
  // list asked for before a read was taken may still say "mentioned": it does not bring the "@" back.
  const clock = useRef(0);
  const reads = useRef(new Map<string, "pending" | number>());
  const withReads = useCallback(
    (listed: RoomListResponse["rooms"], askedAt: number) =>
      listed.map((other) => {
        const read = reads.current.get(other.id);
        const seen = read === "pending" || (read !== undefined && read > askedAt);
        return seen && other.mentioned ? { ...other, mentioned: false } : other;
      }),
    [],
  );
  const seen = useCallback(
    async (id: string, seq: number) => {
      reads.current.set(id, "pending");
      markMentioned(id, false);
      const told = await markRoomRead(client, id, seq);
      // A mention that arrived meanwhile took the Room out of `reads`: it stays mentioned.
      if (told && reads.current.get(id) === "pending") reads.current.set(id, ++clock.current);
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
        reads.current.delete(mentionedIn);
        markMentioned(mentionedIn, true);
      }),
    [realtime, markMentioned],
  );

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (reopen === null) return;
    const next = roomPath(reopen);
    window.history.replaceState(null, "", next);
    setPath(next);
  }, [reopen]);

  useEffect(() => {
    let current = true;
    const askedAt = clock.current;
    void fetchRooms(client).then((result) => {
      if (!current) return;
      if (result.ok) {
        const listed = withReads(result.value.rooms, askedAt);
        // A Room created before this answer arrived is newer than the list: keep it first, as addRoom put it.
        setRooms((created) => [
          ...(created ?? []).filter((room) => !listed.some((other) => other.id === room.id)),
          ...listed,
        ]);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setRoomsError(failureText(result.failure));
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut, withReads]);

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
  }, [client, roomId, user.id, workspace.id, failureText, onSignedOut]);

  function go(next: string) {
    window.history.pushState(null, "", next);
    setPath(next);
  }

  const openRoom = (id: string) => go(roomPath(id));

  async function addRoom(name: string): Promise<string | null> {
    const result = await createRoom(client, name);
    if (result.ok) {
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

  /** The person left the Room or was taken out of it: it leaves the list, and its address reads "Room not found". */
  function leftRoom(id: string) {
    setRooms((listed) => listed?.filter((other) => other.id !== id) ?? null);
    setRoom((current) =>
      current?.kind === "loaded" && current.room.id === id ? { kind: "not-found", roomId: id } : current,
    );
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
  const notFound = route.kind === "room-not-found" || room?.kind === "not-found";
  const newRoom = (variant: "default" | "outline") => (
    <Button variant={variant} onClick={() => setCreatingRoom(true)}>
      New room
    </Button>
  );

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      <WorkSidebar
        area="work"
        onOpenManage={onOpenManage}
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={roomsError}
        selectedRoomId={roomId}
        onOpenRoom={openRoom}
        libraryOpen={route.kind === "agents"}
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
            key={room.room.id}
            client={client}
            realtime={realtime}
            room={room.room}
            workspaceName={workspace.name}
            user={user}
            failureText={failureText}
            onSignedOut={onSignedOut}
            onRemoved={() => leftRoom(room.room.id)}
            onRenamed={(name) => renamedRoom(room.room.id, name)}
            // #17: the Room seen up to `seq` clears its "@", here and, through the API, on the next reading.
            onSeen={(seq) => seen(room.room.id, seq)}
            banner={banner}
          />
        )}
        {route.kind === "agents" && (
          <AgentCatalog client={client} failureText={failureText} onSignedOut={onSignedOut} banner={banner} />
        )}
        {route.kind !== "agents" && (room === null || notFound || room.kind === "failed") && (
          <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
            <WorkHeader title="Work" />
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

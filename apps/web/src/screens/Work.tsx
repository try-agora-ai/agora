import type { MeResponse, RoomListResponse, RoomResponse } from "@agora/contracts";
import { type CSSProperties, useEffect, useState } from "react";
import { RoomView } from "@/components/agora/room-view.tsx";
import { WorkSidebar } from "@/components/agora/work-sidebar.tsx";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiClient, type ApiFailure, fetchRoom, fetchRooms } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { roomPath, routeOf } from "@/lib/route.ts";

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
};

// Figma: the AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

type RoomState =
  | { kind: "loading"; roomId: string }
  | { kind: "loaded"; room: RoomResponse }
  | { kind: "not-found"; roomId: string }
  | { kind: "failed"; roomId: string; message: string };

/** Work: the sidebar with the person's Rooms and, in the center, the Room the address points to. */
export function Work({ client, realtime, user, workspace, initialPath, failureText, onSignedOut, onSignOut }: Props) {
  const [path, setPath] = useState(initialPath);
  const [rooms, setRooms] = useState<RoomListResponse["rooms"] | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const route = routeOf(path);
  const roomId = route.kind === "room" ? route.roomId : null;

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    let current = true;
    void fetchRooms(client).then((result) => {
      if (!current) return;
      if (result.ok) setRooms(result.value.rooms);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRoomsError(failureText(result.failure));
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut]);

  useEffect(() => {
    if (roomId === null) {
      setRoom(null);
      return;
    }
    let current = true;
    setRoom({ kind: "loading", roomId });
    void fetchRoom(client, roomId).then((result) => {
      if (!current) return;
      if (result.ok) setRoom({ kind: "loaded", room: result.value });
      else if (result.failure === "not_found") setRoom({ kind: "not-found", roomId });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRoom({ kind: "failed", roomId, message: failureText(result.failure) });
    });
    return () => {
      current = false;
    };
  }, [client, roomId, failureText, onSignedOut]);

  function openRoom(id: string) {
    const next = roomPath(id);
    window.history.pushState(null, "", next);
    setPath(next);
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      <WorkSidebar
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={roomsError}
        selectedRoomId={roomId}
        onOpenRoom={openRoom}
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
            user={user}
            failureText={failureText}
            onSignedOut={onSignedOut}
          />
        )}
        {(route.kind === "room-not-found" || room?.kind === "not-found") && (
          <p className="p-7 text-muted-foreground">Room not found.</p>
        )}
        {room?.kind === "failed" && (
          <p role="alert" className="p-7">
            {room.message}
          </p>
        )}
      </main>
    </SidebarProvider>
  );
}

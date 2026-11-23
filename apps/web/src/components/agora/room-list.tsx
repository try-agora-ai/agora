import { Archive, Hash, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar";
import type { Pins } from "@/hooks/use-pinned-rooms.ts";
import type { ListedRoom } from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { AreaLoading } from "./area-loading.tsx";
import { Item } from "./item.tsx";
import { LoadError } from "./load-error.tsx";
import { PinMenu } from "./pinned-list.tsx";
import { Shortcut } from "./shortcut.tsx";

type Props = {
  /** `null` while the list loads; State=Empty is an empty list. */
  rooms: ListedRoom[] | null;
  /** Message to show when the list could not be loaded. */
  error: string | null;
  onRetry: () => Promise<void>;
  pending?: boolean;
  selectedRoomId: string | null;
  onOpenRoom: (roomId: string) => void;
  onNewRoom: () => void;
  /** #441: the filter "Archived": whether the list shows the archived Rooms in place of the others, and its switch. */
  archived?: { shown: boolean; onToggle: () => void };
  /** #1234: "Pin to top" in each row's "…"; the pinned Rooms show in "Pinned" instead. */
  pins?: Pins;
};

/**
 * pen.dev: Navigation / Room list (State=Some|Empty|Loading|Error), design/91-room-list/. The person's Rooms in Work
 * with a Navigation / Item each, and the "+" that opens New Room. Each State is what these props show, not a
 * prop. The marks follow the priority approved in prototype PR #3 (#417).
 */
export function RoomList({
  rooms,
  error,
  selectedRoomId,
  onOpenRoom,
  onNewRoom,
  onRetry,
  pending,
  archived,
  pins,
}: Props) {
  const showingArchived = archived?.shown ?? false;
  return (
    <SidebarGroup className="gap-1 p-0">
      <div className="flex items-center px-2">
        <SidebarGroupLabel
          id="rooms-label"
          className="h-auto flex-1 px-0 text-xs leading-normal font-normal text-sidebar-foreground"
        >
          {showingArchived ? "Archived" : "Rooms"}
        </SidebarGroupLabel>
        {archived && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="mr-1 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
            aria-label="Archived Rooms"
            aria-pressed={showingArchived}
            onClick={archived.onToggle}
          >
            <Archive />
          </Button>
        )}
        {/* #651: C opens New Room, as the Dust's C opens a new conversation. */}
        <Shortcut keys="C" className="mr-1" />
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground w-10 [&_svg:not([class*='size-'])]:size-4"
          aria-label="New Room"
          aria-keyshortcuts="C"
          onClick={onNewRoom}
        >
          <Plus />
        </Button>
      </div>
      {error !== null && (
        <LoadError
          message={error}
          onRetry={onRetry}
          pending={pending}
          className="text-sidebar-foreground [&_button]:text-sidebar-foreground"
        />
      )}
      {rooms === null && error === null && <AreaLoading className="h-9 animate-pulse rounded-md bg-sidebar-accent" />}
      {/* Neutral on purpose: it does not hint at Rooms the person cannot see (#108). */}
      {rooms?.length === 0 && (
        <p className="text-xs leading-normal text-sidebar-foreground/64">
          {showingArchived ? "No archived Rooms" : "No Rooms yet"}
        </p>
      )}
      {rooms !== null && (
        <SidebarMenu aria-labelledby="rooms-label" className="gap-1">
          {rooms
            .filter((room) => !pins?.has(room.id))
            .map((room) => (
              <Item
                key={room.id}
                state={room.id === selectedRoomId ? "active" : "default"}
                icon={Hash}
                label={room.name}
                href={roomPath(room.id)}
                onOpen={() => onOpenRoom(room.id)}
                working={room.access === "member" && room.agentWorking}
                mentioned={room.mentioned}
                approval={room.access === "member" && (room.pendingApprovals ?? 0) > 0}
                noAccess={room.access === "suspended"}
                actionRoom={pins !== undefined}
              >
                {pins && <PinMenu id={room.id} label={room.name} pins={pins} />}
              </Item>
            ))}
        </SidebarMenu>
      )}
    </SidebarGroup>
  );
}

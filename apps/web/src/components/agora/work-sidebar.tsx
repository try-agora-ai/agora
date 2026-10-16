import type { MeResponse, RoomListResponse } from "@agora/contracts";
import { Hash, Library, PanelsTopLeft, Plus, Settings2 } from "lucide-react";
import type { MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { initialsOf } from "@/lib/initials.ts";
import { roomPath } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";

type Props = {
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  /** `null` while the list loads. */
  rooms: RoomListResponse["rooms"] | null;
  /** Message to show when the list could not be loaded. */
  roomsError: string | null;
  selectedRoomId: string | null;
  onOpenRoom: (roomId: string) => void;
  /** Whether Library is the area open: Library → Agents (#16). */
  libraryOpen: boolean;
  onOpenLibrary: () => void;
  onOpenWork: () => void;
  onNewRoom: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  signOutError: string | null;
};

/**
 * Figma: Navigation / AppSidebar (Area=Work, State=Expanded, Rooms=Some|Empty) with Navigation / Item for each Room
 * and the "+" that opens New room.
 */
export function WorkSidebar({
  user,
  workspace,
  rooms,
  roomsError,
  selectedRoomId,
  onOpenRoom,
  libraryOpen,
  onOpenLibrary,
  onOpenWork,
  onNewRoom,
  onSignOut,
  signingOut,
  signOutError,
}: Props) {
  const open = (roomId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    // A plain click stays in the page; a click with a modifier opens a new tab, as any link.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpenRoom(roomId);
  };

  return (
    <Sidebar
      collapsible="none"
      role="navigation"
      aria-label="Sidebar"
      className="h-svh w-68 gap-4 border-r border-sidebar-border p-4"
    >
      <SidebarHeader className="gap-4 p-0">
        <p className="font-[Instrument_Serif] text-[38px] leading-11">Agora</p>
        <div className="flex gap-1">
          <Button
            variant={libraryOpen ? "ghost" : "secondary"}
            className={cn(
              "h-10 gap-2 rounded-lg text-[13px]",
              libraryOpen ? "w-10 text-sidebar-foreground" : "w-31 text-foreground",
            )}
            aria-label={libraryOpen ? "Work" : undefined}
            aria-current={libraryOpen ? undefined : "page"}
            onClick={libraryOpen ? onOpenWork : undefined}
          >
            <PanelsTopLeft className="size-5" />
            {!libraryOpen && "Work"}
          </Button>
          {/* Library holds Agents for now (#16); Manage comes with its own issue and is for Owners only (glossary). */}
          <Button
            variant={libraryOpen ? "secondary" : "ghost"}
            className={cn(
              "h-10 gap-2 rounded-lg text-[13px]",
              libraryOpen ? "w-31 text-foreground" : "w-10 text-sidebar-foreground",
            )}
            aria-label={libraryOpen ? undefined : "Library"}
            aria-current={libraryOpen ? "page" : undefined}
            onClick={onOpenLibrary}
          >
            <Library className="size-5" />
            {libraryOpen && "Library"}
          </Button>
          {workspace.role === "owner" && (
            <Button
              variant="ghost"
              size="icon"
              className="size-10 rounded-lg text-sidebar-foreground"
              aria-label="Manage"
              disabled
            >
              <Settings2 className="size-5" />
            </Button>
          )}
        </div>
        <div className="flex h-11 items-center gap-2 rounded-lg border border-sidebar-border bg-sidebar-accent p-2">
          <span
            aria-hidden
            className="flex w-6 items-center justify-center rounded-md bg-secondary text-[11px] leading-[17px] text-foreground"
          >
            {initialsOf(workspace.name)}
          </span>
          <span className="truncate text-[13px] font-medium">{workspace.name}</span>
        </div>
      </SidebarHeader>
      <SidebarContent className="gap-1">
        <SidebarGroup className="gap-1 p-0">
          <div className="flex items-center">
            <SidebarGroupLabel
              id="rooms-label"
              className="h-auto flex-1 px-0 text-xs leading-[18px] font-normal text-sidebar-foreground"
            >
              Rooms
            </SidebarGroupLabel>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&_svg:not([class*='size-'])]:size-6"
              aria-label="New room"
              onClick={onNewRoom}
            >
              <Plus />
            </Button>
          </div>
          {roomsError !== null && (
            <p role="alert" className="text-xs">
              {roomsError}
            </p>
          )}
          {rooms === null && roomsError === null && <Skeleton className="h-9 bg-sidebar-accent" />}
          {/* Neutral on purpose: it does not hint at Rooms the person cannot see (#108). */}
          {rooms?.length === 0 && <p className="text-xs leading-[18px] text-sidebar-foreground/64">No Rooms yet</p>}
          {rooms !== null && (
            <SidebarMenu aria-labelledby="rooms-label" className="gap-1">
              {rooms.map((room) => {
                const selected = room.id === selectedRoomId;
                return (
                  <SidebarMenuItem key={room.id}>
                    <SidebarMenuButton
                      asChild
                      isActive={selected}
                      className="h-9 gap-2 rounded-lg p-2 text-[13px] font-medium data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground [&_svg]:size-5"
                    >
                      <a href={roomPath(room.id)} aria-current={selected ? "page" : undefined} onClick={open(room.id)}>
                        <Hash aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{room.name}</span>
                        {/* #17: a message the person has not seen mentions them, until they open the Room. */}
                        {room.mentioned && (
                          <>
                            <span aria-hidden className="shrink-0 text-[13px] leading-5 font-semibold text-primary">
                              @
                            </span>
                            <span className="sr-only">, mentioned</span>
                          </>
                        )}
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          )}
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="gap-2 p-0">
        {signOutError !== null && (
          <p role="alert" className="text-xs">
            {signOutError}
          </p>
        )}
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className="flex size-8 items-center justify-center rounded-xl bg-secondary text-xs text-foreground"
          >
            {initialsOf(user.name)}
          </span>
          <span className="flex-1 truncate text-[13px] font-medium">{user.name}</span>
          <Button
            variant="ghost"
            size="sm"
            className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            onClick={onSignOut}
            disabled={signingOut}
          >
            Sign out
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

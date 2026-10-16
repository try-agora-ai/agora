import type { MeResponse, RoomListResponse } from "@agora/contracts";
import { Hash, Library, MessagesSquare, PanelsTopLeft, Plus, Settings2 } from "lucide-react";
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
import { ALL_ROOMS_PATH, roomPath } from "@/lib/route.ts";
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
  /** The area open: Work, Library → Agents (#16) or Manage → All rooms (#21), which only Owners have. */
  area: "work" | "library" | "manage";
  onOpenLibrary: () => void;
  onOpenWork: () => void;
  onOpenManage: () => void;
  onNewRoom: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  signOutError: string | null;
};

const AREA_BUTTON = "h-10 gap-2 rounded-lg text-[13px]";
const NAV_ITEM =
  "h-9 gap-2 rounded-lg p-2 text-[13px] font-medium data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground [&_svg]:size-5";

/**
 * Figma: Navigation / AppSidebar (Area=Work, State=Expanded, Rooms=Some|Empty) with Navigation / Item for each Room
 * and the "+" that opens New room. In Manage (pen.dev, #21: Manage / All rooms), the pages of Manage instead. The
 * button of the area open shows its name; the others are icons.
 */
export function WorkSidebar({
  user,
  workspace,
  rooms,
  roomsError,
  selectedRoomId,
  onOpenRoom,
  area,
  onOpenLibrary,
  onOpenWork,
  onOpenManage,
  onNewRoom,
  onSignOut,
  signingOut,
  signOutError,
}: Props) {
  // A plain click stays in the page; a click with a modifier opens a new tab, as any link.
  const inPage = (go: () => void) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    go();
  };
  const open = (roomId: string) => inPage(() => onOpenRoom(roomId));
  const areaButton = (name: string, current: boolean) => ({
    variant: current ? ("secondary" as const) : ("ghost" as const),
    className: cn(AREA_BUTTON, current ? "w-31 text-foreground" : "w-10 text-sidebar-foreground"),
    "aria-label": current ? undefined : name,
    "aria-current": current ? ("page" as const) : undefined,
  });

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
          <Button {...areaButton("Work", area === "work")} onClick={area === "work" ? undefined : onOpenWork}>
            <PanelsTopLeft className="size-5" />
            {area === "work" && "Work"}
          </Button>
          {/* Library holds Agents for now (#16). */}
          <Button {...areaButton("Library", area === "library")} onClick={onOpenLibrary}>
            <Library className="size-5" />
            {area === "library" && "Library"}
          </Button>
          {/* Manage is for Owners only (glossary); the API refuses anyone else again. */}
          {workspace.role === "owner" && (
            <Button {...areaButton("Manage", area === "manage")} onClick={onOpenManage}>
              <Settings2 className="size-5" />
              {area === "manage" && "Manage"}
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
        {area === "manage" && (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel
              id="manage-label"
              className="h-auto px-0 text-xs leading-[18px] font-normal text-sidebar-foreground"
            >
              Manage
            </SidebarGroupLabel>
            {/* Members comes with its own issue (#127); All rooms is the page of #21. */}
            <SidebarMenu aria-labelledby="manage-label" className="gap-1">
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive className={NAV_ITEM}>
                  <a href={ALL_ROOMS_PATH} aria-current="page" onClick={inPage(onOpenManage)}>
                    <MessagesSquare aria-hidden />
                    <span>All rooms</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        )}
        {area !== "manage" && (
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
                      <SidebarMenuButton asChild isActive={selected} className={NAV_ITEM}>
                        <a
                          href={roomPath(room.id)}
                          aria-current={selected ? "page" : undefined}
                          onClick={open(room.id)}
                        >
                          <Hash aria-hidden />
                          <span>{room.name}</span>
                        </a>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            )}
          </SidebarGroup>
        )}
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

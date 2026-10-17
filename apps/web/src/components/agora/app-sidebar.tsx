import type { MeResponse, RoomListResponse } from "@agora/contracts";
import { Activity, Hash, Library, MessagesSquare, PanelsTopLeft, Plus, Settings2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { initialsOf } from "@/lib/initials.ts";
import { ALL_ROOMS_PATH, MEMBERS_PATH, RUNS_PATH, roomPath } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { Item } from "./item.tsx";
import { ProfileButton } from "./profile-button.tsx";
import { Wordmark } from "./wordmark.tsx";

type Common = {
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  onOpenWork: () => void;
  /** Library → Agents (#16). */
  onOpenLibrary: () => void;
  /** Only Owners have Manage (glossary). */
  onOpenManage: () => void;
  onSignOut: () => void;
  signingOut: boolean;
  signOutError: string | null;
};

/** Work, and Library → Agents (#16), which shows the Rooms beside it as Work does. */
type RoomsArea = {
  area: "work" | "library";
  /** `null` while the list loads; Rooms=Empty is an empty list. */
  rooms: RoomListResponse["rooms"] | null;
  /** Message to show when the list could not be loaded. */
  roomsError: string | null;
  selectedRoomId: string | null;
  onOpenRoom: (roomId: string) => void;
  onNewRoom: () => void;
};

type ManageArea = {
  area: "manage";
  /** The page of Manage open: Members (#127), All rooms (#21) or Runs (#22). */
  page: "members" | "all-rooms" | "runs";
  onOpenMembers: () => void;
  onOpenAllRooms: () => void;
  onOpenRuns: () => void;
};

type Props = Common & (RoomsArea | ManageArea);

/**
 * pen.dev: Navigation / AppSidebar (Area=Work|Library|Manage, Rooms=Some|Empty), design/89-navigation/. In Work and
 * Library, a Navigation / Item for each Room and the "+" that opens New room; in Manage, its pages. The button of the
 * current area shows its name; the others are icons. Rooms is the `rooms` list.
 */
export function AppSidebar(props: Props) {
  const { user, workspace, onOpenWork, onOpenLibrary, onOpenManage, onSignOut, signingOut, signOutError } = props;
  const current = props.area;
  const areaButton = (area: typeof current) =>
    current === area
      ? "h-10 gap-2 rounded-lg text-[13px] text-foreground w-31"
      : "size-10 rounded-lg text-sidebar-foreground";

  return (
    <Sidebar
      collapsible="none"
      role="navigation"
      aria-label="Sidebar"
      className="h-svh w-68 gap-4 border-r border-sidebar-border p-4"
    >
      <SidebarHeader className="gap-4 p-0">
        {/* The sidebar sets the wordmark on a 44 px line, not the brand pages' 1.02. */}
        <Wordmark color="ivory" className="leading-11" />
        <div className="flex gap-1">
          <Button
            variant={current === "work" ? "secondary" : "ghost"}
            size={current === "work" ? "default" : "icon"}
            className={areaButton("work")}
            aria-current={current === "work" ? "page" : undefined}
            aria-label={current === "work" ? undefined : "Work"}
            onClick={current === "work" ? undefined : onOpenWork}
          >
            <PanelsTopLeft className="size-5" />
            {current === "work" && "Work"}
          </Button>
          {/* Library holds Agents for now (#16). */}
          <Button
            variant={current === "library" ? "secondary" : "ghost"}
            size={current === "library" ? "default" : "icon"}
            className={areaButton("library")}
            aria-current={current === "library" ? "page" : undefined}
            aria-label={current === "library" ? undefined : "Library"}
            onClick={onOpenLibrary}
          >
            <Library className="size-5" />
            {current === "library" && "Library"}
          </Button>
          {workspace.role === "owner" && (
            <Button
              variant={current === "manage" ? "secondary" : "ghost"}
              size={current === "manage" ? "default" : "icon"}
              className={cn(areaButton("manage"), current === "manage" && "w-auto px-3")}
              aria-current={current === "manage" ? "page" : undefined}
              aria-label={current === "manage" ? undefined : "Manage"}
              onClick={current === "manage" ? undefined : onOpenManage}
            >
              <Settings2 className="size-5" />
              {current === "manage" && "Manage"}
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
        {props.area !== "manage" ? (
          <RoomsGroup {...props} />
        ) : (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel
              id="manage-label"
              className="h-auto px-0 text-xs leading-[18px] font-normal text-sidebar-foreground"
            >
              Manage
            </SidebarGroupLabel>
            <SidebarMenu aria-labelledby="manage-label" className="gap-1">
              <Item
                state={props.page === "members" ? "active" : "default"}
                icon={Users}
                label="Members"
                href={MEMBERS_PATH}
                onOpen={props.onOpenMembers}
              />
              <Item
                state={props.page === "all-rooms" ? "active" : "default"}
                icon={MessagesSquare}
                label="All rooms"
                href={ALL_ROOMS_PATH}
                onOpen={props.onOpenAllRooms}
              />
              <Item
                state={props.page === "runs" ? "active" : "default"}
                icon={Activity}
                label="Runs"
                href={RUNS_PATH}
                onOpen={props.onOpenRuns}
              />
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="gap-2 p-0">
        {signOutError !== null && (
          <p role="alert" className="text-xs">
            {signOutError}
          </p>
        )}
        <ProfileButton name={user.name} email={user.email} onSignOut={onSignOut} signingOut={signingOut} />
      </SidebarFooter>
    </Sidebar>
  );
}

/** Work and Library: the person's Rooms and the "+" that opens New room. */
function RoomsGroup({ rooms, roomsError, selectedRoomId, onOpenRoom, onNewRoom }: RoomsArea) {
  return (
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
          {rooms.map((room) => (
            <Item
              key={room.id}
              state={room.id === selectedRoomId ? "active" : "default"}
              icon={Hash}
              label={room.name}
              href={roomPath(room.id)}
              onOpen={() => onOpenRoom(room.id)}
            >
              {/* pen.dev, Navigation / Room item, Mentioned=Yes (#17): a mention not seen yet, until the Room opens. */}
              {room.mentioned && (
                <>
                  <span aria-hidden className="shrink-0 text-[13px] leading-5 font-semibold text-sidebar-primary">
                    @
                  </span>
                  <span className="sr-only">, mentioned</span>
                </>
              )}
            </Item>
          ))}
        </SidebarMenu>
      )}
    </SidebarGroup>
  );
}

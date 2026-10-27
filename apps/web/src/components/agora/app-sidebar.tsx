import type { MeResponse } from "@agora/contracts";
import {
  Activity,
  Bot,
  Layers,
  Library,
  MessagesSquare,
  PanelsTopLeft,
  Plug,
  Settings2,
  Users,
  Wrench,
} from "lucide-react";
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
import type { ListedRoom } from "@/lib/api.ts";
import { initialsOf } from "@/lib/initials.ts";
import {
  AGENTS_PATH,
  ALL_ROOMS_PATH,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  MEMBERS_PATH,
  RUNS_PATH,
  TOOLS_PATH,
} from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { Item } from "./item.tsx";
import { ProfileButton } from "./profile-button.tsx";
import { RoomList } from "./room-list.tsx";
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
  rooms: ListedRoom[] | null;
  /** Message to show when the list could not be loaded. */
  roomsError: string | null;
  onRetryRooms: () => Promise<void>;
  roomsPending?: boolean;
  selectedRoomId: string | null;
  onOpenRoom: (roomId: string) => void;
  onNewRoom: () => void;
  /**
   * In Library, its pages above the Rooms (design/241-library-collections, decision 1): Agents, Connections, only for
   * Owners (design/240-library-connections, decision 6), Collections, and Tools, only for Owners (design/379-tools,
   * decision 1).
   */
  library?: {
    page: "agents" | "connections" | "collections" | "tools";
    onOpenAgents: () => void;
    onOpenConnections: () => void;
    onOpenCollections: () => void;
    onOpenTools: () => void;
  };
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
 * Library, the Navigation / Room list (#91); in Manage, its pages. The button of the
 * current area shows its name; the others are icons. Rooms is the `rooms` list.
 */
export function AppSidebar(props: Props) {
  const { user, workspace, onOpenWork, onOpenLibrary, onOpenManage, onSignOut, signingOut, signOutError } = props;
  const current = props.area;
  const areaButton = (area: typeof current) =>
    current === area
      ? "h-10 gap-2 rounded-lg text-13 text-foreground w-31"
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
            className="flex w-6 items-center justify-center rounded-md bg-secondary text-11 leading-4.25 text-foreground"
          >
            {initialsOf(workspace.name)}
          </span>
          <span className="truncate text-13 font-medium">{workspace.name}</span>
        </div>
      </SidebarHeader>
      <SidebarContent className="gap-4">
        {props.area !== "manage" && props.library && (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel
              id="library-label"
              className="h-auto px-0 text-xs leading-normal font-normal text-sidebar-foreground"
            >
              Library
            </SidebarGroupLabel>
            <SidebarMenu aria-labelledby="library-label" className="gap-1">
              <Item
                state={props.library.page === "agents" ? "active" : "default"}
                icon={Bot}
                label="Agents"
                href={AGENTS_PATH}
                onOpen={props.library.onOpenAgents}
              />
              {workspace.role === "owner" && (
                <Item
                  state={props.library.page === "connections" ? "active" : "default"}
                  icon={Plug}
                  label="Connections"
                  href={CONNECTIONS_PATH}
                  onOpen={props.library.onOpenConnections}
                />
              )}
              <Item
                state={props.library.page === "collections" ? "active" : "default"}
                icon={Layers}
                label="Collections"
                href={COLLECTIONS_PATH}
                onOpen={props.library.onOpenCollections}
              />
              {workspace.role === "owner" && (
                <Item
                  state={props.library.page === "tools" ? "active" : "default"}
                  icon={Wrench}
                  label="Tools"
                  href={TOOLS_PATH}
                  onOpen={props.library.onOpenTools}
                />
              )}
            </SidebarMenu>
          </SidebarGroup>
        )}
        {props.area !== "manage" ? (
          <RoomList
            rooms={props.rooms}
            error={props.roomsError}
            onRetry={props.onRetryRooms}
            pending={props.roomsPending}
            selectedRoomId={props.selectedRoomId}
            onOpenRoom={props.onOpenRoom}
            onNewRoom={props.onNewRoom}
          />
        ) : (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel
              id="manage-label"
              className="h-auto px-0 text-xs leading-normal font-normal text-sidebar-foreground"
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

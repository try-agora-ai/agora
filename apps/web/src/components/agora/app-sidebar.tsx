import type { MeResponse } from "@agora/contracts";
import {
  Activity,
  Blocks,
  Bot,
  ChevronRight,
  Folder,
  Library,
  MessagesSquare,
  PanelLeft,
  PanelLeftClose,
  PanelsTopLeft,
  Plug,
  Search,
  Settings2,
  Users,
  Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ListedRoom } from "@/lib/api.ts";
import { initialsOf } from "@/lib/initials.ts";
import {
  AGENTS_PATH,
  ALL_ROOMS_PATH,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  PEOPLE_PATH,
  RUNS_PATH,
  SKILLS_PATH,
  TOOLS_PATH,
} from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { CollectionNavigation } from "./collection-navigation.tsx";
import { Item } from "./item.tsx";
import { ProfileButton } from "./profile-button.tsx";
import { RoomList } from "./room-list.tsx";
import { Wordmark } from "./wordmark.tsx";

type Common = {
  /** #478: the page's address; a new one closes the drawer, so what was chosen in it opens with the drawer away. */
  path?: string;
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
  /** #624: My accounts, the person's own accounts on the personal Tools. */
  onOpenAccounts?: () => void;
};

/**
 * Rooms belong to Work; Library receives the same shell state but never draws the list (#416), and #474 Manage
 * neither, in the same shell.
 */
type RoomsArea = {
  /** `null` while the list loads; Rooms=Empty is an empty list. */
  rooms: ListedRoom[] | null;
  /** Message to show when the list could not be loaded. */
  roomsError: string | null;
  onRetryRooms: () => Promise<void>;
  roomsPending?: boolean;
  selectedRoomId: string | null;
  onOpenRoom: (roomId: string) => void;
  onNewRoom: () => void;
  /** #441: the filter "Archived" of the list. */
  archivedRooms?: { shown: boolean; onToggle: () => void };
  /** #651: the search of Work, at the top of the content; while it searches, its results take the area's place. */
  search?: { field: ReactNode; results: ReactNode | null };
  /** Daily Library pages and Owner-only Setup (#416). */
  library?: {
    page: "agents" | "connections" | "collections" | "tools" | "skills" | "accounts";
    onOpenAgents: () => void;
    onOpenConnections: () => void;
    onOpenCollections: () => void;
    onOpenTools: () => void;
    onOpenSkills: () => void;
    /** The Collections the person sees, for the tree (#425); `null` before they are read. */
    collections: Array<{ id: string; name: string }> | null;
    /** The Collection open, if any. */
    collectionId: string | null;
    onOpenCollection: (collectionId: string) => void;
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

type Props = Common & RoomsArea & ({ area: "work" | "library" } | ManageArea);

/** #850: compact navigation with each area's existing destinations and access rules. */
export function AppSidebar(props: Props) {
  const {
    user,
    workspace,
    onOpenWork,
    onOpenLibrary,
    onOpenManage,
    onSignOut,
    signingOut,
    signOutError,
    onOpenAccounts,
  } = props;
  const current = props.area;
  const { isMobile, openMobile, setOpenMobile, open, setOpen } = useSidebar();
  const collapsed = !isMobile && !open;
  const setupKey = `agora:sidebar-setup:${workspace.id}:${user.id}`;
  const [setupExpanded, setSetupExpanded] = useState(() => {
    try {
      return localStorage.getItem(setupKey) !== "collapsed";
    } catch {
      return true;
    }
  });
  const setupActive =
    props.area === "library" && ["connections", "tools", "skills"].includes(props.library?.page ?? "");
  const setupOpen = setupActive || setupExpanded;
  const toggleSetup = () => {
    const next = !setupOpen;
    setSetupExpanded(next);
    try {
      localStorage.setItem(setupKey, next ? "expanded" : "collapsed");
    } catch {
      return; // A blocked browser store must not prevent navigation.
    }
  };
  useEffect(() => {
    setOpenMobile(false);
  }, [props.path, setOpenMobile]);
  const areaButton = (area: typeof current) =>
    cn(
      "h-8 min-w-0 gap-0.5 rounded-md px-0.5 py-0 text-xs leading-5 font-normal hover:bg-sidebar-accent text-sidebar-foreground/70 hover:text-sidebar-foreground [&_svg]:size-4",
      area === "work" && !collapsed && "pl-2",
      current === area && "font-semibold",
    );

  const bar = (
    <Sidebar
      collapsible="none"
      role="navigation"
      aria-label="Sidebar"
      className={cn(
        "app-sidebar h-svh shrink-0 gap-0 border-r border-sidebar-border",
        isMobile
          ? "w-72 max-w-[calc(100vw-var(--spacing)*8)] p-3"
          : collapsed
            ? "w-14 p-2"
            : "w-64 [@media(min-width:768px)_and_(max-width:1179px)]:w-56 p-3",
      )}
    >
      <SidebarHeader className="gap-2 p-0">
        <div className={cn("flex items-center gap-2", collapsed ? "flex-col" : "h-7 justify-between px-2")}>
          <Wordmark color="ivory" abbreviated={collapsed} className="text-lg leading-5" />
          {!isMobile && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  onClick={() => setOpen(!open)}
                  className="shrink-0 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
                >
                  {collapsed ? <PanelLeft aria-hidden /> : <PanelLeftClose aria-hidden />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{collapsed ? "Expand sidebar" : "Collapse sidebar"}</TooltipContent>
            </Tooltip>
          )}
        </div>
        {!collapsed && (
          <div className="flex h-9 min-w-0 items-center gap-2 px-2">
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center rounded-md bg-secondary text-11 leading-4.25 text-foreground"
            >
              {initialsOf(workspace.name)}
            </span>
            <span className="min-w-0 flex-1 truncate text-13 font-medium">{workspace.name}</span>
          </div>
        )}
        <fieldset
          aria-label="Workspace areas"
          className={cn("flex gap-0.5", collapsed ? "flex-col items-center" : "h-8 items-center")}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="default"
                className={areaButton("work")}
                aria-label="Work"
                aria-current={current === "work" ? "page" : undefined}
                onClick={current === "work" ? undefined : onOpenWork}
              >
                <PanelsTopLeft aria-hidden />
                {!collapsed && <span className="truncate">Work</span>}
              </Button>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="bottom">Work</TooltipContent>}
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="default"
                className={areaButton("library")}
                aria-label="Library"
                aria-current={current === "library" ? "page" : undefined}
                onClick={onOpenLibrary}
              >
                <Library aria-hidden />
                {!collapsed && <span className="truncate">Library</span>}
              </Button>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="bottom">Library</TooltipContent>}
          </Tooltip>
          {workspace.role === "owner" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="default"
                  className={areaButton("manage")}
                  aria-label="Manage"
                  aria-current={current === "manage" ? "page" : undefined}
                  onClick={current === "manage" ? undefined : onOpenManage}
                >
                  <Settings2 aria-hidden />
                  {!collapsed && <span className="truncate">Manage</span>}
                </Button>
              </TooltipTrigger>
              {collapsed && <TooltipContent side="bottom">Manage</TooltipContent>}
            </Tooltip>
          )}
        </fieldset>
      </SidebarHeader>
      {collapsed && props.area !== "manage" && props.search && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Search Work"
              className="mx-auto mt-2 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
              onClick={() => {
                setOpen(true);
                requestAnimationFrame(() =>
                  document.querySelector<HTMLInputElement>('.app-sidebar input[type="search"]')?.focus(),
                );
              }}
            >
              <Search aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Search Work</TooltipContent>
        </Tooltip>
      )}
      <SidebarContent className={cn("gap-0 pt-2", collapsed && "hidden")} hidden={collapsed}>
        {props.area !== "manage" && props.search && <div className="pb-4">{props.search.field}</div>}
        {props.area !== "manage" && props.search?.results}
        {props.area === "library" && !props.search?.results && props.library && (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel id="library-label" className="sr-only">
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
              <Item
                state={props.library.page === "collections" ? "active" : "default"}
                icon={Folder}
                label="Collections"
                href={COLLECTIONS_PATH}
                onOpen={props.library.onOpenCollections}
              >
                <CollectionNavigation
                  collections={props.library.collections}
                  selectedId={props.library.collectionId}
                  onOpen={props.library.onOpenCollection}
                />
              </Item>
            </SidebarMenu>
            {workspace.role === "owner" && (
              <>
                <SidebarSeparator className="mx-0 mt-5 mb-2 w-full" />
                <Button
                  id="setup-label"
                  variant="ghost"
                  aria-expanded={setupOpen}
                  aria-controls="sidebar-setup"
                  onClick={toggleSetup}
                  className="h-8 justify-start gap-3 px-2 text-11 font-normal tracking-wider text-sidebar-foreground/70 uppercase hover:bg-sidebar-accent hover:text-sidebar-foreground aria-expanded:bg-transparent aria-expanded:text-sidebar-foreground"
                >
                  <ChevronRight aria-hidden className={cn("size-4 transition-transform", setupOpen && "rotate-90")} />
                  Setup
                </Button>
                {setupOpen && (
                  <SidebarMenu id="sidebar-setup" aria-labelledby="setup-label" className="gap-1">
                    <Item
                      state={props.library.page === "connections" ? "active" : "default"}
                      icon={Plug}
                      label="Connections"
                      href={CONNECTIONS_PATH}
                      onOpen={props.library.onOpenConnections}
                    />
                    <Item
                      state={props.library.page === "tools" ? "active" : "default"}
                      icon={Wrench}
                      label="Tools"
                      href={TOOLS_PATH}
                      onOpen={props.library.onOpenTools}
                    />
                    <Item
                      state={props.library.page === "skills" ? "active" : "default"}
                      icon={Blocks}
                      label="Skills"
                      href={SKILLS_PATH}
                      onOpen={props.library.onOpenSkills}
                    />
                  </SidebarMenu>
                )}
              </>
            )}
          </SidebarGroup>
        )}
        {props.area === "work" && !props.search?.results && (
          <RoomList
            rooms={props.rooms}
            error={props.roomsError}
            onRetry={props.onRetryRooms}
            pending={props.roomsPending}
            selectedRoomId={props.selectedRoomId}
            onOpenRoom={props.onOpenRoom}
            onNewRoom={props.onNewRoom}
            archived={props.archivedRooms}
          />
        )}
        {props.area === "manage" && (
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
                label="People"
                href={PEOPLE_PATH}
                onOpen={props.onOpenMembers}
              />
              <Item
                state={props.page === "all-rooms" ? "active" : "default"}
                icon={MessagesSquare}
                label="All Rooms"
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
      <SidebarFooter className="mt-auto gap-2 p-0">
        {signOutError !== null && (
          <p role="alert" className="text-xs">
            {signOutError}
          </p>
        )}
        <ProfileButton
          collapsed={collapsed}
          name={user.name}
          email={user.email}
          onSignOut={onSignOut}
          signingOut={signingOut}
          {...(onOpenAccounts === undefined ? {} : { onOpenAccounts })}
        />
      </SidebarFooter>
    </Sidebar>
  );
  if (!isMobile) return <TooltipProvider>{bar}</TooltipProvider>;
  // #478 (WCAG 1.4.10): below the breakpoint the same sidebar is a drawer over the page, opened by a button in the top
  // left corner, where the pages leave room for it; Esc or a click outside closes it, and the focus goes back to the
  // button.
  return (
    <TooltipProvider>
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetTrigger asChild>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Open sidebar"
            className="fixed top-2.5 left-2 z-30 bg-background"
          >
            <PanelLeft aria-hidden />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-auto gap-0 border-0 p-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Sidebar</SheetTitle>
          <SheetDescription className="sr-only">Work, Library and Manage, and the Rooms.</SheetDescription>
          {bar}
        </SheetContent>
      </Sheet>
    </TooltipProvider>
  );
}

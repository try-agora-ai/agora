import type { MeResponse } from "@agora/contracts";
import {
  Activity,
  Blocks,
  Bot,
  Folder,
  Library,
  MessagesSquare,
  PanelLeft,
  PanelsTopLeft,
  Plug,
  Settings2,
  Users,
  Wrench,
} from "lucide-react";
import { type ReactNode, type RefObject, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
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
  /** #478: the button that opens the sidebar's drawer, which gets the focus back when the drawer closes. */
  drawerButton?: RefObject<HTMLButtonElement | null>;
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

/** AppSidebar follows the approved #415 Workbench (agora-design-system, cb5e3cf); #416 keeps each area's content separate. */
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
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const areaButton = (area: typeof current) =>
    cn(
      "h-11 min-w-0 flex-col gap-0.5 rounded-md px-1 py-0 leading-3.5 font-normal hover:bg-sidebar-accent text-sidebar-foreground/70 hover:text-sidebar-foreground [&_svg]:size-4",
      current === area && "bg-[oklch(from_var(--sidebar)_calc(l+0.06)_c_h)]! text-sidebar-foreground font-medium",
    );

  const bar = (
    <Sidebar
      collapsible="none"
      role="navigation"
      aria-label="Sidebar"
      className="app-sidebar h-svh w-68 [@media(max-width:1180px)]:w-56 shrink-0 gap-0 border-r border-sidebar-border p-4"
    >
      <SidebarHeader className="gap-4 p-0">
        {/* The sidebar sets the wordmark on a 44 px line, not the brand pages' 1.02. */}
        <Wordmark color="ivory" className="leading-11" />
        <div className="flex h-11 items-center gap-2 rounded-lg border border-sidebar-border bg-sidebar-accent p-2">
          <span
            aria-hidden
            className="flex w-6 items-center justify-center rounded-md bg-secondary text-11 leading-4.25 text-foreground"
          >
            {initialsOf(workspace.name)}
          </span>
          <span className="truncate text-13 font-medium">{workspace.name}</span>
        </div>
        <fieldset
          aria-label="Workspace areas"
          className="grid h-12.5 auto-cols-fr grid-flow-col gap-0.5 rounded-xl bg-sidebar-accent p-0.75"
        >
          <Button
            variant="ghost"
            size="default"
            className={areaButton("work")}
            aria-label="Work"
            aria-current={current === "work" ? "page" : undefined}
            onClick={current === "work" ? undefined : onOpenWork}
          >
            <PanelsTopLeft className="size-5" />
            <span className="max-w-full truncate text-11 leading-3.5">Work</span>
          </Button>
          <Button
            variant="ghost"
            size="default"
            className={areaButton("library")}
            aria-label="Library"
            aria-current={current === "library" ? "page" : undefined}
            onClick={onOpenLibrary}
          >
            <Library className="size-5" />
            <span className="max-w-full truncate text-11 leading-3.5">Library</span>
          </Button>
          {workspace.role === "owner" && (
            <Button
              variant="ghost"
              size="default"
              className={areaButton("manage")}
              aria-label="Manage"
              aria-current={current === "manage" ? "page" : undefined}
              onClick={current === "manage" ? undefined : onOpenManage}
            >
              <Settings2 className="size-5" />
              <span className="max-w-full truncate text-11 leading-3.5">Manage</span>
            </Button>
          )}
        </fieldset>
      </SidebarHeader>
      <SidebarContent className="gap-0 pt-4">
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
                <SidebarGroupLabel
                  id="setup-label"
                  className="h-auto px-2.5 pt-3 text-11 font-normal tracking-wider text-sidebar-foreground/70 uppercase"
                >
                  Setup
                </SidebarGroupLabel>
                <SidebarMenu aria-labelledby="setup-label" className="gap-1">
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
      <SidebarFooter className="gap-2 p-0">
        {signOutError !== null && (
          <p role="alert" className="text-xs">
            {signOutError}
          </p>
        )}
        <ProfileButton
          name={user.name}
          email={user.email}
          onSignOut={onSignOut}
          signingOut={signingOut}
          {...(onOpenAccounts === undefined ? {} : { onOpenAccounts })}
        />
      </SidebarFooter>
    </Sidebar>
  );
  if (!isMobile) return bar;
  // #478 (WCAG 1.4.10): below the breakpoint the same sidebar is a drawer over the page, opened by `DrawerButton`; Esc
  // or a click outside closes it, and the focus goes back to that button.
  return (
    <Sheet open={openMobile} onOpenChange={setOpenMobile}>
      <SheetContent
        side="left"
        className="w-auto gap-0 border-0 p-0 [&>button]:hidden"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          props.drawerButton?.current?.focus();
        }}
      >
        <SheetTitle className="sr-only">Sidebar</SheetTitle>
        <SheetDescription className="sr-only">Work, Library and Manage, and the Rooms.</SheetDescription>
        {bar}
      </SheetContent>
    </Sheet>
  );
}

/**
 * #478: the button that opens the sidebar's drawer, below the breakpoint only, in the top left corner, where the pages
 * leave room for it. A new address closes the drawer: what was chosen in it opens with the drawer out of the way.
 */
export function DrawerButton({ path, ref }: { path: string; ref: RefObject<HTMLButtonElement | null> }) {
  const { isMobile, setOpenMobile } = useSidebar();
  useEffect(() => {
    setOpenMobile(false);
  }, [path, setOpenMobile]);
  if (!isMobile) return null;
  return (
    <Button
      ref={ref}
      variant="outline"
      size="icon-sm"
      aria-label="Open sidebar"
      className="fixed top-2.5 left-2 z-30 bg-background"
      onClick={() => setOpenMobile(true)}
    >
      <PanelLeft aria-hidden />
    </Button>
  );
}

import type { MeResponse } from "@agora/contracts";
import {
  Activity,
  Blocks,
  Bot,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  CreditCard,
  Folder,
  Inbox,
  Library,
  Lock,
  MessagesSquare,
  PanelLeft,
  PanelLeftClose,
  PanelsTopLeft,
  Plug,
  Repeat,
  Search,
  Settings2,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Pins } from "@/hooks/use-pinned-rooms.ts";
import type { ListedRoom } from "@/lib/api.ts";
import { initialsOf } from "@/lib/initials.ts";
import {
  AGENTS_PATH,
  ALL_ROOMS_PATH,
  BILLING_PATH,
  COLLECTIONS_PATH,
  CONNECTIONS_PATH,
  GOVERNANCE_PATH,
  MODELS_PATH,
  PEOPLE_PATH,
  ROUTINES_PATH,
  RUNS_PATH,
  SECURITY_PATH,
  SKILLS_PATH,
  TOOLS_PATH,
  USAGE_PATH,
  WAITING_PATH,
} from "@/lib/route.ts";
import { createsSkills, managesPeople, seesBilling } from "@/lib/workspace-role.ts";
import { CollectionNavigation, type NavigationCollection } from "./collection-navigation.tsx";
import { Item } from "./item.tsx";
import { ProfileButton } from "./profile-button.tsx";
import { RoomList } from "./room-list.tsx";
import { Wordmark } from "./wordmark.tsx";
import { focusWorkSearch } from "./work-search.tsx";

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
  /** ADR-0124: Notifications, this browser's notifications on or off. */
  onOpenNotifications?: () => void;
  /** #1232: Send feedback to the Agora team, where the API takes it. */
  onOpenFeedback?: (() => void) | undefined;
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
  /** ADR-0086, #801: the personal chat in Work: where a new conversation starts, above the Rooms, and its history, under them. */
  personalChat?: { start: ReactNode; history: ReactNode };
  /** #1234: "Pinned", the Rooms and direct messages the person pinned, above the Rooms. */
  pinned?: ReactNode;
  /** #1234: pinning in the Rooms' rows; left out while the list shows the archived ones. */
  roomPins?: Pins;
  /** ADR-0135: the person's direct messages in Work, under the Rooms. */
  directMessages?: ReactNode;
  /** ADR-0126: "Waiting on you", with the count of what was not seen. */
  waiting?: { count: number; active: boolean; onOpen: () => void };
  /** ADR-0125: the search of messages, a page of Work. */
  /** #651: the search of Work, at the top of the content; while it searches, its results take the area's place. */
  search?: { field: ReactNode; results: ReactNode | null };
  /** #944: Agents, the Owner pages Skills and Tools, and Knowledge with Collections and Connections. */
  library?: {
    page: "agents" | "connections" | "collections" | "tools" | "skills" | "accounts" | "routines";
    onOpenAgents: () => void;
    /** ADR-0123: Library → Routines, for anyone of the workspace. */
    onOpenRoutines?: () => void;
    onOpenConnections: () => void;
    onOpenCollections: () => void;
    onOpenTools: () => void;
    onOpenSkills: () => void;
    /** The Collections the person sees, for the tree (#425); `null` before they are read. */
    collections: NavigationCollection[] | null;
    /** The Collection open, if any. */
    collectionId: string | null;
    onOpenCollection: (collectionId: string) => void;
  };
};

type ManageArea = {
  area: "manage";
  /**
   * The page of Manage open: Members (#127), All rooms (#21), Governance (#948), Runs (#22), Models (#950), Usage (#949),
   * Billing (#1340) or Security (#997).
   */
  page: "members" | "all-rooms" | "governance" | "runs" | "models" | "usage" | "billing" | "security";
  onOpenMembers: () => void;
  onOpenAllRooms: () => void;
  onOpenGovernance: () => void;
  onOpenSecurity: () => void;
  onOpenRuns: () => void;
  onOpenModels: () => void;
  onOpenUsage: () => void;
  onOpenBilling: () => void;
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
    onOpenNotifications,
    onOpenFeedback,
  } = props;
  const current = props.area;
  const { isMobile, openMobile, setOpenMobile, open, setOpen } = useSidebar();
  const collapsed = !isMobile && !open;
  // Stryker disable next-line BooleanLiteral: only onOpenChange opens or closes this menu, so it writes the value before any close focus reads it.
  const areaMenuOpen = useRef(false);
  const areaSelector = useRef<HTMLButtonElement>(null);
  const areaMenuEscaped = useRef(false);
  const knowledgeKey = `agora:sidebar-knowledge:${workspace.id}:${user.id}`;
  const [knowledgeExpanded, setKnowledgeExpanded] = useState(() => {
    try {
      return localStorage.getItem(knowledgeKey) !== "collapsed";
    } catch {
      return true;
    }
  });
  // The current destination is never hidden by a collapsed group.
  const knowledgeActive = props.library?.page === "collections" || props.library?.page === "connections";
  const knowledgeOpen = knowledgeActive || knowledgeExpanded;
  const toggleKnowledge = () => {
    const next = !knowledgeOpen;
    try {
      if (next) localStorage.removeItem(knowledgeKey);
      else localStorage.setItem(knowledgeKey, "collapsed");
      setKnowledgeExpanded(next);
    } catch {
      // A blocked browser store must not prevent navigation.
      setKnowledgeExpanded(next);
    }
  };
  const owner = workspace.role === "owner";
  useEffect(() => {
    setOpenMobile(false);
  }, [props.path, setOpenMobile]);
  const areas = [
    { value: "work", label: "Work", icon: PanelsTopLeft, onOpen: onOpenWork },
    { value: "library", label: "Library", icon: Library, onOpen: onOpenLibrary },
    ...(managesPeople(workspace.role)
      ? [{ value: "manage", label: "Manage", icon: Settings2, onOpen: onOpenManage }]
      : []),
  ];
  const activeArea =
    current === "manage"
      ? { label: "Manage", icon: Settings2 }
      : current === "library"
        ? { label: "Library", icon: Library }
        : { label: "Work", icon: PanelsTopLeft };
  const ActiveAreaIcon = activeArea.icon;
  const collapseLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  const bar = (
    <Sidebar
      collapsible="none"
      role="navigation"
      aria-label="Sidebar"
      data-collapsed={collapsed}
      data-mobile={isMobile}
      // #1310: the sidebar reads the interface role, so w-64 is 288 px and w-14 63 (docs/DESIGN.md, "Papéis da escala").
      className="app-sidebar group/app-sidebar h-svh w-64 shrink-0 gap-0 border-r border-sidebar-border p-3 data-[mobile=true]:max-w-[calc(100vw-var(--spacing)*8)] data-[collapsed=true]:w-14 data-[collapsed=true]:p-2"
    >
      <SidebarHeader className="gap-2 p-0">
        <div className="flex h-7 items-center justify-between gap-2 px-2 group-data-[collapsed=true]/app-sidebar:h-auto group-data-[collapsed=true]/app-sidebar:flex-col group-data-[collapsed=true]/app-sidebar:px-0">
          <Wordmark color="ink" abbreviated={collapsed} className="text-lg leading-5" />
          {!isMobile && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={collapseLabel}
                  onClick={() => setOpen(!open)}
                  className="w-10 shrink-0 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
                >
                  {collapsed ? <PanelLeft aria-hidden /> : <PanelLeftClose aria-hidden />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{collapseLabel}</TooltipContent>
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
        <DropdownMenu
          modal={false}
          onOpenChange={(next) => {
            areaMenuOpen.current = next;
          }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={areaSelector}
                  variant="outline"
                  aria-label={activeArea.label}
                  aria-current="page"
                  className="sidebar-area-selector h-10 w-full justify-start gap-3 border-sidebar-border bg-transparent px-1.75 has-data-[icon=inline-start]:pl-1.75 text-13 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground group-data-[collapsed=true]/app-sidebar:h-8 group-data-[collapsed=true]/app-sidebar:justify-center group-data-[collapsed=true]/app-sidebar:px-0 group-data-[collapsed=true]/app-sidebar:has-data-[icon=inline-start]:pl-0"
                >
                  <ActiveAreaIcon aria-hidden data-icon="inline-start" />
                  {!collapsed && (
                    <>
                      <span className="min-w-0 flex-1 truncate text-left">{activeArea.label}</span>
                      <span className="flex w-10 shrink-0 justify-center">
                        <ChevronDown aria-hidden />
                      </span>
                    </>
                  )}
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="right">{activeArea.label}</TooltipContent>}
          </Tooltip>
          <DropdownMenuContent
            aria-labelledby={undefined}
            aria-label="Workspace areas"
            onInteractOutside={(event) => {
              // #928: the exiting menu must not cancel the trigger's next toggle as an outside click.
              if (
                event.detail.originalEvent.type === "pointerdown" &&
                event.target instanceof Node &&
                // Stryker disable next-line OptionalChaining: the selector renders unconditionally beside its menu, so it is mounted whenever the menu reports an outside interaction; TypeScript still requires the guard.
                areaSelector.current?.contains(event.target)
              )
                event.preventDefault();
            }}
            onEscapeKeyDown={() => {
              areaMenuEscaped.current = true;
            }}
            onCloseAutoFocus={(event) => {
              const escaped = areaMenuEscaped.current;
              areaMenuEscaped.current = false;
              // #928: an earlier close can finish after reopening; restoring its focus dismisses the new menu.
              // The page owns focus after navigation; otherwise Radix returns to the selector.
              if (areaMenuOpen.current) {
                event.preventDefault();
              } else if (escaped) {
                // A menu reopened during its exit animation can still have the destination's focus, and that focus
                // outside stops Radix from returning to the selector; its own handler still prevents the default focus.
                // Stryker disable next-line OptionalChaining: Escape reaches the menu only while its selector, rendered unconditionally beside it, is mounted, and Radix restores focus in the next task; TypeScript still requires the guard.
                areaSelector.current?.focus();
              } else if (
                Array.from(document.getElementsByTagName("main")).some((main) => main.contains(document.activeElement))
              ) {
                event.preventDefault();
              }
            }}
            side={collapsed ? "right" : "bottom"}
            align="start"
            className="min-w-52"
          >
            <DropdownMenuLabel>Workspace areas</DropdownMenuLabel>
            <DropdownMenuGroup>
              {areas.map(({ value, label, icon: Icon, onOpen }) => (
                <DropdownMenuItem
                  key={value}
                  aria-label={label}
                  aria-current={current === value ? "page" : undefined}
                  onSelect={() => {
                    if (current !== value) {
                      onOpen();
                    }
                  }}
                  className="h-9 gap-3"
                >
                  <Icon aria-hidden />
                  <span className="flex-1">{label}</span>
                  {current === value ? (
                    <Check aria-hidden />
                  ) : (
                    value === "manage" && (
                      <span aria-hidden className="text-xs text-muted-foreground">
                        Owner
                      </span>
                    )
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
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
                flushSync(() => setOpen(true));
                focusWorkSearch();
              }}
            >
              <Search aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Search Work</TooltipContent>
        </Tooltip>
      )}
      <SidebarContent className="gap-0 pt-2" hidden={collapsed}>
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
              {/* #996: Skills for whoever Governance lets create them; Tools stay with the Owner. */}
              {createsSkills(workspace) && (
                <Item
                  state={props.library.page === "skills" ? "active" : undefined}
                  icon={Blocks}
                  label="Skills"
                  href={SKILLS_PATH}
                  onOpen={props.library.onOpenSkills}
                />
              )}
              {props.library.onOpenRoutines && (
                <Item
                  state={props.library.page === "routines" ? "active" : undefined}
                  icon={Repeat}
                  label="Routines"
                  href={ROUTINES_PATH}
                  onOpen={props.library.onOpenRoutines}
                />
              )}
              {owner && (
                <Item
                  state={props.library.page === "tools" ? "active" : undefined}
                  icon={Wrench}
                  label="Tools"
                  href={TOOLS_PATH}
                  onOpen={props.library.onOpenTools}
                />
              )}
              <SidebarMenuItem className="flex flex-col gap-1">
                <SidebarSeparator className="mx-0 mt-4 mb-1 w-full" />
                <Button
                  id="knowledge-label"
                  variant="ghost"
                  aria-expanded={knowledgeOpen}
                  aria-controls="sidebar-knowledge"
                  onClick={toggleKnowledge}
                  className="h-8 justify-start gap-3 px-2 text-11 font-normal tracking-wider text-sidebar-foreground/70 uppercase hover:bg-sidebar-accent hover:text-sidebar-foreground aria-expanded:bg-transparent aria-expanded:text-sidebar-foreground"
                >
                  <ChevronRight aria-hidden className="size-4 transition-transform" />
                  Knowledge
                </Button>
                {knowledgeOpen && (
                  <SidebarMenu id="sidebar-knowledge" aria-labelledby="knowledge-label" className="gap-1">
                    <Item
                      state={props.library.page === "collections" ? "active" : undefined}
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
                    {owner && (
                      <Item
                        state={props.library.page === "connections" ? "active" : undefined}
                        icon={Plug}
                        label="Connections"
                        href={CONNECTIONS_PATH}
                        onOpen={props.library.onOpenConnections}
                      />
                    )}
                  </SidebarMenu>
                )}
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        )}
        {props.area === "work" && !props.search?.results && (
          <>
            {props.waiting && (
              <SidebarMenu aria-label="Your work" className="gap-1 pb-2">
                {props.waiting && (
                  <Item
                    state={props.waiting.active ? "active" : "default"}
                    icon={Inbox}
                    label="Waiting on you"
                    href={WAITING_PATH}
                    onOpen={props.waiting.onOpen}
                    count={props.waiting.count}
                  />
                )}
              </SidebarMenu>
            )}
            {props.personalChat?.start}
            {props.pinned}
            <RoomList
              rooms={props.rooms}
              error={props.roomsError}
              onRetry={props.onRetryRooms}
              pending={props.roomsPending}
              selectedRoomId={props.selectedRoomId}
              onOpenRoom={props.onOpenRoom}
              onNewRoom={props.onNewRoom}
              archived={props.archivedRooms}
              pins={props.roomPins}
            />
            {props.directMessages}
            {props.personalChat?.history}
          </>
        )}
        {props.area === "manage" && (
          <SidebarGroup className="gap-1 p-0">
            <SidebarGroupLabel
              id="manage-label"
              className="h-auto px-2 text-xs leading-normal font-normal text-sidebar-foreground"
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
              {/* ADR-0107: All Rooms, Governance, Runs, Models (#950) and Security (#997) stay with the Owner; a Manager has People, Usage and Billing (#1378). */}
              {workspace.role === "owner" && (
                <>
                  <Item
                    // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                    state={props.page === "all-rooms" ? "active" : "default"}
                    icon={MessagesSquare}
                    label="All Rooms"
                    href={ALL_ROOMS_PATH}
                    onOpen={props.onOpenAllRooms}
                  />
                  <Item
                    // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                    state={props.page === "governance" ? "active" : "default"}
                    icon={ShieldCheck}
                    label="Governance"
                    href={GOVERNANCE_PATH}
                    onOpen={props.onOpenGovernance}
                  />
                  <Item
                    // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                    state={props.page === "runs" ? "active" : "default"}
                    icon={Activity}
                    label="Runs"
                    href={RUNS_PATH}
                    onOpen={props.onOpenRuns}
                  />
                  <Item
                    // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                    state={props.page === "models" ? "active" : "default"}
                    icon={Cpu}
                    label="Models"
                    href={MODELS_PATH}
                    onOpen={props.onOpenModels}
                  />
                </>
              )}
              <Item
                state={props.page === "usage" ? "active" : undefined}
                icon={ChartColumn}
                label="Usage"
                href={USAGE_PATH}
                onOpen={props.onOpenUsage}
              />
              {seesBilling(workspace.role) && (
                <Item
                  // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                  state={props.page === "billing" ? "active" : "default"}
                  icon={CreditCard}
                  label="Billing"
                  href={BILLING_PATH}
                  onOpen={props.onOpenBilling}
                />
              )}
              {workspace.role === "owner" && (
                <Item
                  // Stryker disable next-line StringLiteral: Item reads only "active"; "default" and "" both draw it inactive.
                  state={props.page === "security" ? "active" : "default"}
                  icon={Lock}
                  label="Security"
                  href={SECURITY_PATH}
                  onOpen={props.onOpenSecurity}
                />
              )}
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
          photo={{ userId: user.id, version: user.photoVersion }}
          onSignOut={onSignOut}
          signingOut={signingOut}
          {...(onOpenAccounts === undefined ? {} : { onOpenAccounts })}
          {...(onOpenNotifications === undefined ? {} : { onOpenNotifications })}
          onOpenFeedback={onOpenFeedback}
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

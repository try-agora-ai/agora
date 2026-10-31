import type { LucideIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils.ts";
import { RoomMarkIcon } from "./room-mark-icon.tsx";

type Props = {
  /** Active is the page or the Room open. */
  state: "default" | "active";
  icon: LucideIcon;
  label: string;
  href: string;
  onOpen: () => void;
  /** A Room's mention not seen yet (#17), shown by RoomMarkIcon. */
  mentioned?: boolean;
  /** design/380-approvals: a request waits for a member decision, without any content or count. */
  approval?: boolean;
  /** An agent has a run working in the Room (#417). */
  working?: boolean;
  /**
   * #310: a Room the person is suspended in: the label stays dimmed; the lock names No access in its tooltip and aria-label.
   */
  noAccess?: boolean;
  /** What hangs under the link in the same menu item: the Collections of Library (#425). */
  children?: ReactNode;
};

/** A plain click stays in the page; a click with a modifier opens a new tab, as any link. */
export const inPage = (go: () => void) => (event: MouseEvent<HTMLAnchorElement>) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  go();
};

/**
 * Navigation / Item, one link of the AppSidebar: a
 * page of Manage or a Room of Work. It sits in a SidebarMenu. The signals are symbols for the eye and words for a
 * screen reader. Only the highest priority mark appears, as approved in prototype PR #3 (#417).
 */
export function Item({
  state,
  icon: Icon,
  label,
  href,
  onOpen,
  mentioned = false,
  working = false,
  approval = false,
  noAccess = false,
  children,
}: Props) {
  const active = state === "active";
  // design/299-room-access, Work / No access: open or not, a Room without access keeps the dimmed sidebar foreground,
  // and open, it sits on the sidebar accent instead of the primary fill of a Room the person can read.
  const dimmed = "text-sidebar-foreground/64";
  const fill = noAccess
    ? "data-active:bg-sidebar-accent data-active:text-sidebar-foreground/64"
    : "data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground";
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={active}
        className={cn("h-9 gap-2 rounded-lg p-2 text-13 font-medium [&_svg]:size-5", fill)}
      >
        <a href={href} aria-current={active ? "page" : undefined} onClick={inPage(onOpen)}>
          <Icon aria-hidden className={cn(noAccess && dimmed)} />
          <span className={cn("min-w-0 flex-1 truncate", noAccess && dimmed)}>{label}</span>
          {(noAccess || approval || mentioned || working) && (
            <>
              {" "}
              <RoomMarkIcon mark={noAccess ? "no-access" : approval ? "approval" : mentioned ? "mention" : "working"} />
            </>
          )}
        </a>
      </SidebarMenuButton>
      {children}
    </SidebarMenuItem>
  );
}

import type { LucideIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

type Props = {
  /** Active is the page or the Room open. */
  state: "default" | "active";
  icon: LucideIcon;
  label: string;
  href: string;
  onOpen: () => void;
  /** A Room's mention not seen yet (#17): the "@" after the label. */
  mentioned?: boolean;
  /** design/380-approvals: a request waits for a member decision, without any content or count. */
  approval?: boolean;
  /** An agent has a run working in the Room (#176): the working dots after the label. */
  working?: boolean;
  /**
   * #310: a Room the person is suspended in (design/299-room-access, Work / No access / Room list): the label dimmed
   * and "No access" at the right edge, for the eye and for a screen reader.
   */
  noAccess?: boolean;
};

/** A plain click stays in the page; a click with a modifier opens a new tab, as any link. */
const inPage = (go: () => void) => (event: MouseEvent<HTMLAnchorElement>) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  go();
};

/**
 * pen.dev: Navigation / Item (State=Default|Active, Mentioned=No|Yes, Working=No|Yes), one link of the AppSidebar: a
 * page of Manage or a Room of Work. It sits in a SidebarMenu. The signals are symbols for the eye and words for a
 * screen reader; with both, the dots come first and the "@" keeps the right edge (#176). No access is #299's mark.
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
          {noAccess && (
            <>
              <span aria-hidden className={cn("shrink-0 text-xs leading-normal font-normal", dimmed)}>
                No access
              </span>
              <span className="sr-only">, no access</span>
            </>
          )}
          {working && (
            <>
              <WorkingDots dotClassName={active ? "bg-sidebar-primary-foreground" : "bg-sidebar-foreground"} />
              <span className="sr-only">, agent working</span>
            </>
          )}
          {approval && !noAccess && (
            <span
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 text-xs leading-normal font-medium",
                active
                  ? "bg-sidebar-primary-foreground text-sidebar-primary"
                  : "bg-sidebar-primary text-sidebar-primary-foreground",
              )}
            >
              Approval needed
            </span>
          )}
          {mentioned && (
            <>
              {/* On the Room open, the sidebar primary would vanish on the fill of the same colour (#91). */}
              <span
                aria-hidden
                className={cn(
                  "shrink-0 text-13 leading-5 font-semibold",
                  active ? "text-sidebar-primary-foreground" : "text-sidebar-primary",
                )}
              >
                @
              </span>
              <span className="sr-only">, mentioned</span>
            </>
          )}
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

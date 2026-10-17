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
  /** An agent has a run working in the Room (#176): the working dots after the label. */
  working?: boolean;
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
 * screen reader; with both, the dots come first and the "@" keeps the right edge (#176).
 */
export function Item({ state, icon: Icon, label, href, onOpen, mentioned = false, working = false }: Props) {
  const active = state === "active";
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={active}
        className="h-9 gap-2 rounded-lg p-2 text-[13px] font-medium data-active:bg-sidebar-primary data-active:text-sidebar-primary-foreground [&_svg]:size-5"
      >
        <a href={href} aria-current={active ? "page" : undefined} onClick={inPage(onOpen)}>
          <Icon aria-hidden />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {working && (
            <>
              <WorkingDots dotClassName={active ? "bg-sidebar-primary-foreground" : "bg-sidebar-foreground"} />
              <span className="sr-only">, agent working</span>
            </>
          )}
          {mentioned && (
            <>
              {/* On the Room open, the sidebar primary would vanish on the fill of the same colour (#91). */}
              <span
                aria-hidden
                className={cn(
                  "shrink-0 text-[13px] leading-5 font-semibold",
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

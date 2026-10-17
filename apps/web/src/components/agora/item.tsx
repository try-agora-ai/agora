import type { LucideIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

type Props = {
  /** Active is the page or the Room open. */
  state: "default" | "active";
  icon: LucideIcon;
  label: string;
  href: string;
  onOpen: () => void;
  /** What follows the label, such as the "@" of a Room's mention. */
  children?: ReactNode;
};

/** A plain click stays in the page; a click with a modifier opens a new tab, as any link. */
const inPage = (go: () => void) => (event: MouseEvent<HTMLAnchorElement>) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  go();
};

/**
 * pen.dev: Navigation / Item (State=Default|Active), one link of the AppSidebar: a page of Manage or a Room of Work.
 * It sits in a SidebarMenu.
 */
export function Item({ state, icon: Icon, label, href, onOpen, children }: Props) {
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
          {children}
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

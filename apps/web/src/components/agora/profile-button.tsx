import { Ellipsis, KeyRound, LogOut } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import { MenuItem } from "./menu-item.tsx";

type Props = {
  collapsed?: boolean;
  name: string;
  email: string;
  onSignOut: () => void;
  signingOut: boolean;
  /** #624: opens My accounts. */
  onOpenAccounts?: () => void;
};

/**
 * pen.dev: Navigation / Profile button (State=Default|Open), the person at the foot of the sidebar and the menu it
 * opens (design/180-profile-menu/, a proposal pending the founder). State=Open is Radix's `aria-expanded`, not a prop.
 * No workspace switching: the founder left it out of epic 1 (#171, #180).
 */
export function ProfileButton({ name, email, onSignOut, signingOut, onOpenAccounts, collapsed = false }: Props) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={signingOut}>
        {/* Named by the name alone: the avatar's initials would read first, here and in the menu Radix labels with
            this button (Chrome keeps aria-hidden text in an aria-labelledby name). */}
        <SidebarMenuButton
          aria-label={name}
          className={cn(
            "h-10 gap-2 rounded-lg text-13 font-medium aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground",
            collapsed ? "justify-center p-0" : "p-2",
          )}
        >
          <Avatar kind="person" name={name} className="size-5" />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="flex w-10 shrink-0 justify-center">
                <Ellipsis aria-hidden className="size-4" />
              </span>
            </>
          )}
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        {/* The button may cut the name; the menu says whose account it is in full. */}
        <DropdownMenuLabel className="flex flex-col gap-0.5 p-2">
          <span className="text-13 leading-5 font-medium text-foreground">{name}</span>
          <span className="truncate text-xs leading-normal font-normal text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {onOpenAccounts && <MenuItem icon={KeyRound} label="My accounts" onSelect={onOpenAccounts} />}
        <MenuItem icon={LogOut} label="Sign out" onSelect={onSignOut} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

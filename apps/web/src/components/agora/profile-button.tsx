import { Bell, Ellipsis, KeyRound, LogOut, MessageSquare } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { useTheme } from "@/lib/theme.ts";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { MenuItem } from "./menu-item.tsx";

type Props = {
  collapsed: boolean;
  name: string;
  email: string;
  /** ADR-0137 (#1203): the person's own provider photo; the initials without one. */
  photo?: PersonPhoto | undefined;
  onSignOut: () => void;
  signingOut: boolean;
  /** #624: opens My accounts. */
  onOpenAccounts?: () => void;
  /** ADR-0124: opens Notifications, this browser's notifications. */
  onOpenNotifications?: () => void;
  /** #1232: opens Send feedback; absent where the API takes no feedback. */
  onOpenFeedback?: (() => void) | undefined;
};

/**
 * pen.dev: Navigation / Profile button (State=Default|Open), the person at the foot of the sidebar and the menu it
 * opens (design/180-profile-menu/, a proposal pending the founder). State=Open is Radix's `aria-expanded`, not a prop.
 * No workspace switching: the founder left it out of epic 1 (#171, #180).
 */
export function ProfileButton({
  name,
  email,
  photo,
  onSignOut,
  signingOut,
  onOpenAccounts,
  onOpenNotifications,
  onOpenFeedback,
  collapsed,
}: Props) {
  const { theme, chooseTheme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={signingOut}>
        {/* Named by the name alone: the avatar's initials would read first, here and in the menu Radix labels with
            this button (Chrome keeps aria-hidden text in an aria-labelledby name). */}
        <SidebarMenuButton
          aria-label={name}
          data-collapsed={collapsed}
          className="h-10 gap-2 rounded-lg p-2 text-13 font-medium aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground data-[collapsed=true]:justify-center data-[collapsed=true]:p-0"
        >
          <Avatar kind="person" name={name} photo={photo} className="size-5" />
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
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Appearance</DropdownMenuLabel>
          <DropdownMenuRadioGroup aria-label="Appearance" value={theme} onValueChange={chooseTheme}>
            <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {onOpenAccounts && <MenuItem icon={KeyRound} label="My accounts" onSelect={onOpenAccounts} />}
          {onOpenNotifications && <MenuItem icon={Bell} label="Notifications" onSelect={onOpenNotifications} />}
          {onOpenFeedback && <MenuItem icon={MessageSquare} label="Send feedback" onSelect={onOpenFeedback} />}
          <MenuItem icon={LogOut} label="Sign out" onSelect={onSignOut} />
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

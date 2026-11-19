import { Ellipsis, LogOut, type LucideIcon, MessageCircle, ShieldMinus, ShieldPlus, UserMinus } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { Badge } from "./badge.tsx";

export type MemberAction = "message" | "make-admin" | "remove-admin-role" | "remove" | "leave";

/** One item of the row's menu; with `unavailable`, it is turned off and says why (pen.dev: Overlay / Menu item). */
export type MemberRowItem = { action: MemberAction; unavailable?: string };

type Props = {
  /** The name as the panel shows it, "(you)" included. */
  name: string;
  role: "admin" | "member";
  /** pen.dev: State=Suspended (#299), a member who lost access to a Collection of the Room: dimmed and marked. */
  state?: "default" | "suspended";
  presence: "none" | "online";
  /** ADR-0137 (#1203): the person's provider photo; the initials without one. */
  photo?: PersonPhoto | undefined;
  /** What the viewer may do to this person; without items, there is no menu. */
  items: MemberRowItem[];
  /** A change of this person is on its way: the menu waits for it. */
  busy: boolean;
  onAction: (action: MemberAction) => void;
};

const ITEMS: Record<MemberAction, { label: string; icon: LucideIcon; destructive: boolean }> = {
  // ADR-0135: opens the direct message with the person.
  message: { label: "Message", icon: MessageCircle, destructive: false },
  "make-admin": { label: "Make admin", icon: ShieldPlus, destructive: false },
  "remove-admin-role": { label: "Remove admin role", icon: ShieldMinus, destructive: false },
  remove: { label: "Remove from Room", icon: UserMinus, destructive: true },
  leave: { label: "Leave Room", icon: LogOut, destructive: true },
};

/**
 * pen.dev: Room / Member row (State=Default|Active|Suspended). One person of the Room: avatar, name, role and the menu
 * of what the viewer may do to them. State=Active is the row whose menu is open.
 */
export function MemberRow({ name, role, state = "default", presence, photo, items, busy, onAction }: Props) {
  const [open, setOpen] = useState(false);
  const suspended = state === "suspended";
  return (
    <li aria-label={name} className={cn("flex h-13 items-center gap-3 rounded-md px-3 py-2", open && "bg-muted")}>
      <span className={cn("contents", suspended && "[&>*]:opacity-50")}>
        <Avatar kind="person" name={name} presence={presence} photo={photo} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {suspended ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm leading-normal font-medium opacity-50">{name}</span>
            <Badge variant="outline">Suspended</Badge>
          </span>
        ) : (
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
        )}
        <span className="truncate text-xs leading-normal text-muted-foreground">
          {role === "admin" ? "Admin" : "Member"}
        </span>
      </span>
      {items.length > 0 && (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${name}`}
              disabled={busy}
              className="text-muted-foreground aria-expanded:bg-secondary"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-70">
            {items.map(({ action, unavailable }, index) => {
              const item = ITEMS[action];
              const Icon = item.icon;
              return (
                <Fragment key={action}>
                  {index > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    variant={item.destructive && unavailable === undefined ? "destructive" : "default"}
                    disabled={unavailable !== undefined}
                    onSelect={() => onAction(action)}
                    // A turned-off item still reads: it says why, in the menu itself (pen.dev, as the last Owner in #123).
                    className="items-start gap-2 p-2 data-disabled:text-muted-foreground data-disabled:opacity-100"
                  >
                    <Icon aria-hidden className="mt-0.5" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-13 leading-5 font-medium">{item.label}</span>
                      {unavailable !== undefined && (
                        <span className="text-xs leading-normal text-muted-foreground">{unavailable}</span>
                      )}
                    </span>
                  </DropdownMenuItem>
                </Fragment>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

import { Bot } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils.ts";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { RowMenu } from "./row-menu.tsx";

/** The columns of the People and Pending invites tables: name, role, agents or status, and the menu. */
export const PEOPLE_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_--spacing(34)_--spacing(50)_--spacing(8)] items-center gap-x-0";

const ROLE_LABELS = { owner: "Owner", manager: "Manager", member: "Member" } as const;

type Props = {
  /** The name as the list shows it, "(you)" included. */
  name: string;
  email: string;
  /** ADR-0137 (#1203): the person's provider photo; the initials without one. */
  photo?: PersonPhoto | undefined;
  role: "owner" | "manager" | "member";
  canCreateAgents: boolean;
  busy: boolean;
  /** The Overlay / Menu item list; without items, there is no menu. */
  menu: ReactNode;
};

/**
 * pen.dev: People / Person row (State=Default|Active). One person of the workspace: avatar, name and email, role,
 * "Can create agents" and the menu of what the viewer may do. State=Active is the row whose menu is open.
 */
export function PersonRow({ name, email, photo, role, canCreateAgents, busy, menu }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={name} className={cn(PEOPLE_COLUMNS, "h-15 rounded-md px-3", open && "bg-muted")}>
      <span className="flex min-w-0 items-center gap-2.5">
        <Avatar kind="person" name={name} photo={photo} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm leading-normal">{name}</span>
          <span className="truncate text-13 leading-5 text-muted-foreground">{email}</span>
        </span>
      </span>
      <span className="text-sm">{ROLE_LABELS[role]}</span>
      <span>
        {canCreateAgents && (
          <Badge variant="accent" icon={Bot}>
            Can create agents
          </Badge>
        )}
      </span>
      <span className="flex justify-end">
        {menu !== null && (
          <RowMenu label={name} open={open} onOpenChange={setOpen} busy={busy}>
            {menu}
          </RowMenu>
        )}
      </span>
    </li>
  );
}

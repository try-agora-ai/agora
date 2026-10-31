import { Bot } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { RowMenu } from "./row-menu.tsx";

/**
 * The columns of the People and Pending invites tables: name, role, agents or status, and the menu. #478: below the
 * breakpoint the role and the badge stack under the name, aligned with it past the avatar, beside the menu.
 */
export const PEOPLE_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_32px] items-center gap-y-1 md:grid-cols-[minmax(0,1fr)_136px_200px_32px] max-md:[&>:nth-child(2)]:row-start-2 max-md:[&>:nth-child(3)]:row-start-3 max-md:[&>:nth-child(-n+3):not(:first-child)]:pl-10.5 max-md:[&>:nth-child(4)]:col-start-2 max-md:[&>:nth-child(4)]:row-start-1";

type Props = {
  /** The name as the list shows it, "(you)" included. */
  name: string;
  email: string;
  role: "owner" | "member";
  canCreateAgents: boolean;
  busy: boolean;
  /** The Overlay / Menu item list; without items, there is no menu. */
  menu: ReactNode;
};

/**
 * pen.dev: People / Person row (State=Default|Active). One person of the workspace: avatar, name and email, role,
 * "Can create agents" and the menu of what an Owner may do. State=Active is the row whose menu is open.
 */
export function PersonRow({ name, email, role, canCreateAgents, busy, menu }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={name} className={cn(PEOPLE_COLUMNS, "rounded-md px-3 py-2 md:h-15 md:py-0", open && "bg-muted")}>
      <span className="flex min-w-0 items-center gap-2.5">
        <Avatar kind="person" name={name} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm leading-normal">{name}</span>
          <span className="truncate text-13 leading-5 text-muted-foreground">{email}</span>
        </span>
      </span>
      <span className="text-sm">{role === "owner" ? "Owner" : "Member"}</span>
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

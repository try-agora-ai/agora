import { Mail } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";
import { PEOPLE_COLUMNS } from "./person-row.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  email: string;
  /** Who sent it and when: "Invited by Ana Souza · 2 days ago". */
  sent: string;
  /** "Expires in 5 days", or `null` once it expired. */
  expiresIn: string | null;
  busy: boolean;
  /** The Overlay / Menu item list. */
  menu: ReactNode;
};

/**
 * pen.dev: People / Invite row (State=Default|Active). A pending invite: the address, who sent it, the role it
 * gives and how long it lasts. The avatar is People / Avatar, Kind=Invite.
 */
export function InviteRow({ email, sent, expiresIn, busy, menu }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={email} className={cn(PEOPLE_COLUMNS, "h-15 rounded-md px-3", open && "bg-muted")}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-muted">
          <Mail aria-hidden className="size-4 text-muted-foreground" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm leading-[21px] font-medium">{email}</span>
          <span className="truncate text-[13px] leading-5 text-muted-foreground">{sent}</span>
        </span>
      </span>
      {/* ADR-0026: every invite joins as a member; an Owner promotes later. */}
      <span className="text-sm">Member</span>
      <span>
        {expiresIn === null ? (
          <Badge variant="destructive">Expired</Badge>
        ) : (
          <Badge variant="secondary">{expiresIn}</Badge>
        )}
      </span>
      <span className="flex justify-end">
        <RowMenu label={email} open={open} onOpenChange={setOpen} busy={busy}>
          {menu}
        </RowMenu>
      </span>
    </li>
  );
}

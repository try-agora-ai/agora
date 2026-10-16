import { Ellipsis, UserMinus } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { AgentBadge } from "./agent-badge.tsx";
import { PersonAvatar } from "./person-avatar.tsx";

type Props = {
  name: string;
  /** Archived in the catalog: it stays in the Room and cannot be mentioned until restored (#17). */
  archived: boolean;
  /** Only an admin of the Room removes an agent; without it, there is no menu. */
  canRemove: boolean;
  /** The removal is on its way: the menu waits for it. */
  busy: boolean;
  onRemove: () => void;
};

/**
 * An agent in the Members panel (#17). Not drawn in pen.dev yet: it follows Room / Member row, with the Agent badge
 * in place of the role and the menu of the admin with "Remove from Room".
 */
export function AgentRow({ name, archived, canRemove, busy, onRemove }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={name} className={cn("flex h-13 items-center gap-3 rounded-md px-3 py-2", open && "bg-muted")}>
      <PersonAvatar name={name} />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-sm leading-[21px] font-medium">{name}</span>
        <AgentBadge />
        {archived && (
          <Badge variant="outline" className="h-4.5 rounded-md px-1.5 text-[11px] leading-4 font-medium">
            Archived
          </Badge>
        )}
      </span>
      {canRemove && (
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
            <DropdownMenuItem variant="destructive" onSelect={onRemove} className="items-start gap-2 p-2">
              <UserMinus aria-hidden className="mt-0.5" />
              <span className="text-[13px] leading-5 font-medium">Remove from Room</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

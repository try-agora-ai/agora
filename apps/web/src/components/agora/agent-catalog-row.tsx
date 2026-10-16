import type { AgentResponse } from "@agora/contracts";
import { Archive, Pencil } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { MenuItem } from "./menu-item.tsx";
import { PersonAvatar } from "./person-avatar.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  agent: AgentResponse;
  onOpen: () => void;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
};

/**
 * pen.dev: Agents / Agent catalog row (Kind=Workspace|Archived, State=Default|Active, #178). The row opens the agent
 * profile; an active agent ends in the row menu (Edit, Archive), Active while it is open, and an archived one in
 * Restore, its only action. Neither shows to a person who may not manage the agent.
 */
export function AgentCatalogRow({ agent, onOpen, onEdit, onArchive, onRestore }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <li
      aria-label={agent.name}
      className={cn("flex items-center gap-4 rounded-md px-3 py-3 hover:bg-muted", menuOpen && "bg-muted")}
    >
      <button
        type="button"
        aria-label={`Open ${agent.name}`}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <PersonAvatar name={agent.name} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm leading-[21px] font-medium">{agent.name}</span>
            <AgentBadge />
          </span>
          <span className="truncate text-[13px] leading-5 text-muted-foreground">{agent.description}</span>
        </span>
      </button>
      <span className="w-40 shrink-0 truncate text-[13px] leading-5 text-muted-foreground">{agent.model.name}</span>
      {agent.canManage && !agent.archived && (
        <RowMenu label={agent.name} open={menuOpen} onOpenChange={setMenuOpen} busy={false}>
          <MenuItem icon={Pencil} label="Edit" onSelect={onEdit} />
          <DropdownMenuSeparator />
          <MenuItem icon={Archive} label="Archive" destructive onSelect={onArchive} />
        </RowMenu>
      )}
      {agent.canManage && agent.archived && (
        <Button variant="outline" onClick={onRestore}>
          Restore
        </Button>
      )}
    </li>
  );
}

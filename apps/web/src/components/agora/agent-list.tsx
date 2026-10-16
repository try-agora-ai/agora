import type { AgentResponse } from "@agora/contracts";
import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { PersonAvatar } from "./person-avatar.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

export type AgentTab = "workspace" | "archived";

type Props = {
  agents: AgentResponse[];
  tab: AgentTab;
  /** Whether a search filtered `agents`, so an empty list says no agent matched. */
  searching: boolean;
  onOpen: (agent: AgentResponse) => void;
  onEdit: (agent: AgentResponse) => void;
  onArchive: (agent: AgentResponse) => void;
  onRestore: (agent: AgentResponse) => void;
};

/** The agents of one tab of the catalog, with the actions the person may take on each; or why there are none. */
export function AgentList({ agents, tab, searching, onOpen, onEdit, onArchive, onRestore }: Props) {
  return agents.length === 0 ? (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
      <WorkEmptyState
        icon={Bot}
        title={searching ? "No matching agents" : tab === "archived" ? "No archived agents" : "No agents yet"}
        description={
          searching
            ? "Try another name or description."
            : tab === "archived"
              ? "Archived agents show here, and can be restored."
              : "Agents work with people in Rooms when someone mentions them."
        }
      />
    </div>
  ) : (
    <ul
      aria-label={tab === "archived" ? "Archived agents" : "Workspace agents"}
      className="flex min-h-0 flex-col gap-1 overflow-y-auto"
    >
      {agents.map((agent) => (
        <li
          key={agent.id}
          aria-label={agent.name}
          className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-accent"
        >
          <button
            type="button"
            aria-label={`Open ${agent.name}`}
            onClick={() => onOpen(agent)}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <PersonAvatar name={agent.name} />
            <span className="flex min-w-0 flex-col">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm leading-[21px] font-medium">{agent.name}</span>
                <AgentBadge />
              </span>
              <span className={cn("truncate text-xs leading-[18px] text-muted-foreground")}>{agent.description}</span>
            </span>
          </button>
          {agent.canManage && !agent.archived && (
            <>
              <Button variant="ghost" size="sm" onClick={() => onEdit(agent)}>
                Edit
              </Button>
              <Button variant="ghost" size="sm" onClick={() => onArchive(agent)}>
                Archive
              </Button>
            </>
          )}
          {agent.canManage && agent.archived && (
            <Button variant="ghost" size="sm" onClick={() => onRestore(agent)}>
              Restore
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

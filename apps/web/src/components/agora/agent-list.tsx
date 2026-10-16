import type { AgentResponse } from "@agora/contracts";
import { Archive, Bot, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentCatalogRow } from "./agent-catalog-row.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

export type AgentTab = "workspace" | "archived";

type Props = {
  agents: AgentResponse[];
  tab: AgentTab;
  /** The search that filtered `agents`, so an empty list says no agent matched; "" when there is none. */
  query: string;
  /** Whether the person may create agents: the empty catalog says how to get the first one. */
  canCreate: boolean;
  onClearSearch: () => void;
  onOpen: (agent: AgentResponse) => void;
  onEdit: (agent: AgentResponse) => void;
  onArchive: (agent: AgentResponse) => void;
  onRestore: (agent: AgentResponse) => void;
};

const ABOUT = "Agents work with people in Rooms when someone mentions them.";

/** The agents of one tab of the catalog (design/178-agents-library, catalog.pen); or why there are none. */
export function AgentList({ agents, tab, query, canCreate, onClearSearch, ...actions }: Props) {
  const searched = query.trim();
  if (agents.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
        {searched !== "" ? (
          <WorkEmptyState
            icon={Search}
            title="No matching agents"
            description={`No agent's name or description has “${searched}”.`}
          >
            <Button variant="outline" onClick={onClearSearch}>
              Clear search
            </Button>
          </WorkEmptyState>
        ) : tab === "archived" ? (
          <WorkEmptyState
            icon={Archive}
            title="No archived agents"
            description="Archived agents show here, and can be restored."
          />
        ) : (
          <WorkEmptyState
            icon={Bot}
            title="No agents yet"
            description={
              canCreate ? `${ABOUT} Create the first one with New agent.` : `${ABOUT} Ask an Owner to create one.`
            }
          />
        )}
      </div>
    );
  }
  return (
    <ul
      aria-label={tab === "archived" ? "Archived agents" : "Workspace agents"}
      className="flex min-h-0 flex-col overflow-y-auto rounded-lg border p-1"
    >
      {agents.map((agent) => (
        <AgentCatalogRow
          key={agent.id}
          agent={agent}
          onOpen={() => actions.onOpen(agent)}
          onEdit={() => actions.onEdit(agent)}
          onArchive={() => actions.onArchive(agent)}
          onRestore={() => actions.onRestore(agent)}
        />
      ))}
    </ul>
  );
}

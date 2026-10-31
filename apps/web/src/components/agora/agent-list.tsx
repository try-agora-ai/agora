import type { AgentResponse } from "@agora/contracts";
import { Archive, Bot, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentCatalogItem } from "./agent-catalog-item.tsx";
import { LibraryEmpty } from "./library-empty.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

export const AGENT_TABS = ["Workspace", "Archived"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

type Props = {
  agents: AgentResponse[];
  tab: AgentTab;
  /** The search that filtered `agents`, so an empty list says no agent matched; "" when there is none. */
  query: string;
  /** Whether the workspace has no agent at all, active or archived. */
  noAgents: boolean;
  onClearSearch: () => void;
  onOpen: (agent: AgentResponse) => void;
  onEdit: (agent: AgentResponse) => void;
  onArchive: (agent: AgentResponse) => void;
  onRestore: (agent: AgentResponse) => void;
};

/** The agents of one filter of the catalog, or why there are none, and their count (agora-design-system#8, #423). */
export function AgentList({ agents, tab, query, noAgents, onClearSearch, ...actions }: Props) {
  const searched = query.trim();
  return (
    <div className="flex flex-col">
      {agents.length > 0 ? (
        <ul aria-label={`${tab} agents`} className="flex flex-col border-t border-border">
          {agents.map((agent) => (
            <AgentCatalogItem
              key={agent.id}
              agent={agent}
              onOpen={() => actions.onOpen(agent)}
              onEdit={() => actions.onEdit(agent)}
              onArchive={() => actions.onArchive(agent)}
              onRestore={() => actions.onRestore(agent)}
            />
          ))}
        </ul>
      ) : noAgents && searched === "" ? (
        <LibraryEmpty title="No agents yet" description="Nothing to show here yet." />
      ) : (
        <div className="rounded-xl border border-border px-6 py-12">
          {searched !== "" ? (
            <WorkEmptyState
              icon={Search}
              title="No agents found"
              description={`No matching agents in ${tab}. Try another name or purpose.`}
            >
              <Button variant="outline" onClick={onClearSearch}>
                Clear search
              </Button>
            </WorkEmptyState>
          ) : tab === "Archived" ? (
            <WorkEmptyState icon={Archive} title="No archived agents" description="Archived agents will appear here." />
          ) : (
            <WorkEmptyState
              icon={Bot}
              title="No workspace agents yet"
              description="Agents shared with you by your company will appear here."
            />
          )}
        </div>
      )}
      <p role="status" className="mt-4.5 text-right text-xs leading-4.5 text-muted-foreground">
        {agents.length} {agents.length === 1 ? "agent" : "agents"}
      </p>
    </div>
  );
}

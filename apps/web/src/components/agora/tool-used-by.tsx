import type { ToolUsersResponse } from "@agora/contracts";
import { Bot } from "lucide-react";
import { useCallback, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchToolUsers } from "@/lib/api.ts";
import { agentPath } from "@/lib/route.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LoadError } from "./load-error.tsx";

type Agents = ToolUsersResponse["agents"];

/** #429: the reading of a Tool's Used by, the agents that have it; `agents` is `null` until it is read. */
export function useToolUsers(
  client: ApiClient,
  toolId: string,
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
  onSignedOut: () => void,
) {
  const [agents, setAgents] = useState<Agents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchToolUsers(client, toolId, signal), [client, toolId]),
    (result) => {
      if (result.ok) {
        setAgents(result.value.agents);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );
  return { agents, error, pending: reading.pending, retry: reading.retry };
}

/**
 * #429: a Tool's Used by, as a Skill's (#645): the agents whose current version has the Tool, each opening its page,
 * archived ones marked. Giving it to an agent is done in the agent's editor.
 */
export function ToolUsedBy({
  users,
  onOpenAgent,
}: {
  users: ReturnType<typeof useToolUsers>;
  onOpenAgent: (agentId: string) => void;
}) {
  const { agents, error, pending, retry } = users;
  return (
    <div className="flex flex-col gap-3">
      {error !== null && <LoadError message={error} pending={pending} onRetry={retry} />}
      {agents?.length === 0 && (
        <LibraryEmpty title="Not used yet" description="Give it to an agent in the agent's editor." />
      )}
      {agents !== null && agents.length > 0 && (
        <ul aria-label="Agents with this tool" className="flex flex-col border-t border-border">
          {agents.map((agent) => (
            <li key={agent.id} className="flex min-h-14 items-center gap-3 border-b border-border px-4 text-sm">
              <a
                href={agentPath(agent.id)}
                onClick={(event) => {
                  event.preventDefault();
                  onOpenAgent(agent.id);
                }}
                className="flex flex-1 items-center gap-3 font-medium hover:underline"
              >
                <Bot aria-hidden className="size-4 text-muted-foreground" />
                {agent.name}
              </a>
              {agent.archived && <span className="text-xs text-muted-foreground">Archived agent</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

import type { UnapprovedWritesResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, type ApiFailure, fetchToolAccess, fetchUnapprovedWrites } from "@/lib/api.ts";
import { formatDateTime } from "@/lib/date-format.ts";

type Props = {
  client: ApiClient;
  toolId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

const STATUS_TEXT: Record<string, string> = {
  approved: "Waiting to run",
  executing: "Running",
  executed: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
  not_allowed: "Not allowed",
};

/**
 * ADR-0168: the audit of the Tool's writes that an agent's Read and write level ran without anyone approving, the most
 * recent first: which agent, which operation, how it ended and when; never what it sent. For an Owner.
 */
export function UnapprovedWrites({ client, toolId, failureText, onSignedOut }: Props) {
  const [items, setItems] = useState<UnapprovedWritesResponse["items"] | null>(null);
  const [agents, setAgents] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void Promise.all([
      fetchUnapprovedWrites(client, toolId, controller.signal),
      fetchToolAccess(client, toolId, controller.signal),
    ]).then(([writes, access]) => {
      if (!current) return;
      if (!writes.ok) {
        if (writes.failure === "unauthenticated") onSignedOut();
        else setError(failureText(writes.failure));
        return;
      }
      setItems(writes.value.items);
      if (access.ok) setAgents(new Map(access.value.items.map((each) => [each.agent.id, each.agent.name])));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, toolId, failureText, onSignedOut]);

  return (
    <section aria-labelledby="unapproved-writes" className="flex flex-col gap-2">
      <h3 id="unapproved-writes" className="text-13 leading-4.25 font-medium">
        Ran without approval
      </h3>
      {error !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {error}
        </p>
      )}
      {items !== null && items.length === 0 && (
        <p className="text-13 leading-5 text-muted-foreground">No write ran without approval yet.</p>
      )}
      {items !== null && items.length > 0 && (
        <ul aria-label="Ran without approval" className="flex flex-col rounded-lg border border-border p-1">
          {items.map((item) => (
            <li key={item.approvalId} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-3 py-2">
              <span className="min-w-0 flex-1 text-sm leading-normal">
                {`${agents.get(item.agentId) ?? "An agent"} · ${item.operation}`}
              </span>
              <span className="text-13 leading-5 text-muted-foreground">
                {`${STATUS_TEXT[item.status] ?? item.status} · ${formatDateTime(new Date(item.createdAt))}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

import type { PendingToolRequestsResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, decideToolRequest, fetchPendingToolRequests } from "@/lib/api.ts";

type Request = PendingToolRequestsResponse["requests"][number];

type Props = { client: ApiClient; onSignedOut: () => void };

/**
 * Manage / Tool requests (#1405): the agents' pending requests for a Tool of the workspace, for an Owner, who gives it
 * or declines here as on the card in the Room. Without the agent's reason, which is the Room's content and is read
 * there. Nothing is shown while none waits, or when the API gives none (who is not an Owner).
 */
export function PendingToolRequests({ client, onSignedOut }: Props) {
  const [requests, setRequests] = useState<Request[]>([]);
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPendingToolRequests(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setRequests(result.value.requests);
      else if (result.failure === "unauthenticated") onSignedOut();
    });
    return () => controller.abort();
  }, [client, onSignedOut, reads]);

  async function decide(request: Request, decision: "accept" | "decline") {
    if (busy !== null) return;
    setBusy(request.id);
    const result = await decideToolRequest(client, request.id, decision);
    setBusy(null);
    if (result.ok) {
      setSaid({
        text:
          decision === "accept"
            ? `Gave ${request.tool.name} to ${request.agent.name}.`
            : `Declined ${request.tool.name} for ${request.agent.name}.`,
        failed: false,
      });
    } else if (result.failure === "unauthenticated") {
      return onSignedOut();
    } else {
      setSaid({
        text: result.failure === "refused" ? result.message : "Could not reach Agora. Try again.",
        failed: true,
      });
    }
    setReads((count) => count + 1);
  }

  if (requests.length === 0 && said === null) return null;
  return (
    <section aria-labelledby="tool-requests" className="flex flex-col gap-2">
      <h2 id="tool-requests" className="text-sm leading-5 font-semibold">
        Tool requests
      </h2>
      {said !== null && (
        <p
          role={said.failed ? "alert" : "status"}
          className={said.failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
        >
          {said.text}
        </p>
      )}
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {requests.map((request) => (
          <li key={request.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-col">
              <span className="text-13 leading-5 font-medium">
                {request.agent.name} asks for {request.tool.name}
              </span>
              <span className="text-xs text-muted-foreground">in {request.room.name}</span>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                aria-label={`Give ${request.tool.name} to ${request.agent.name}`}
                disabled={busy !== null}
                onClick={() => void decide(request, "accept")}
              >
                Give
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Decline ${request.tool.name} for ${request.agent.name}`}
                disabled={busy !== null}
                onClick={() => void decide(request, "decline")}
              >
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

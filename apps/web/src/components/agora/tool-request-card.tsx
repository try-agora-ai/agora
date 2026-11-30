import type { RoomToolRequestsResponse } from "@agora/contracts";
import { Check, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, decideToolRequest, fetchRoomToolRequests } from "@/lib/api.ts";
import { Badge } from "./badge.tsx";

type Request = RoomToolRequestsResponse["requests"][number];

type Props = {
  /** The `seq` of the `tool_request.created` the card stands for: the API says which request it is. */
  seq: number;
  roomId: string;
  /** How many decisions on requests for a Tool the Room's log holds: a new one reads the card again. */
  decisions: number;
  client: ApiClient;
  onSignedOut: () => void;
};

const LOOK = {
  pending: { label: "Pending", variant: "outline" },
  accepted: { label: "Given", variant: "secondary", icon: Check },
  declined: { label: "Declined", variant: "outline", icon: X },
} as const;

/**
 * Conversation / Tool request (#1405): an agent asks the Owners for a Tool of the workspace it was not given, with why.
 * The Room's log holds nothing of it: which request, its Tool and the reason come from the API, which gives them only to who
 * may see them (the server decides), and the card shows nothing to anyone else. Give and Decline only for an Owner.
 */
export function ToolRequestCard({ seq, roomId, decisions, client, onSignedOut }: Props) {
  const [request, setRequest] = useState<Request | null>(null);
  const [canDecide, setCanDecide] = useState(false);
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchRoomToolRequests(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok) {
        if (result.failure === "unauthenticated") onSignedOut();
        return;
      }
      setRequest(result.value.requests.find((each) => each.seq === seq) ?? null);
      setCanDecide(result.value.canDecide);
    });
    return () => controller.abort();
  }, [client, roomId, seq, decisions, reads, onSignedOut]);

  if (request === null) return null;

  const shown = request;
  async function decide(decision: "accept" | "decline") {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await decideToolRequest(client, shown.id, decision);
    sending.current = false;
    setBusy(false);
    if (!result.ok) {
      if (result.failure === "unauthenticated") return onSignedOut();
      setError(result.failure === "refused" ? result.message : "Could not reach Agora. Try again.");
    }
    // Decided here or elsewhere: the API says how.
    setReads((count) => count + 1);
  }

  const look = LOOK[request.status];
  const decided =
    request.decidedBy === null
      ? null
      : `${request.status === "accepted" ? "Given" : "Declined"} by ${request.decidedBy.name}`;
  const headingId = `tool-request-${request.id}`;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-background"
    >
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h3 id={headingId} className="flex items-center gap-2 text-sm leading-5 font-semibold">
          <Wrench aria-hidden className="size-4 text-muted-foreground" />
          {request.agent.name} asks for {request.tool.name}
        </h3>
        <Badge variant={look.variant} {...("icon" in look ? { icon: look.icon } : {})}>
          {look.label}
        </Badge>
      </header>
      <div className="flex flex-col gap-2 px-4 py-3">
        <p className="text-13 leading-5 break-words whitespace-pre-wrap">{request.reason}</p>
        <p className="text-xs leading-normal text-muted-foreground">
          {decided ??
            (canDecide ? "Giving it adds the Tool to the agent for its next replies." : "Waiting for an Owner")}
        </p>
        {error !== null && (
          <p role="alert" className="text-xs leading-normal text-destructive">
            {error}
          </p>
        )}
      </div>
      {canDecide && request.status === "pending" && (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-4 py-3">
          <Button type="button" onClick={() => void decide("accept")} disabled={busy}>
            Give {request.tool.name}
          </Button>
          <Button type="button" variant="outline" onClick={() => void decide("decline")} disabled={busy}>
            Decline
          </Button>
        </footer>
      )}
    </section>
  );
}

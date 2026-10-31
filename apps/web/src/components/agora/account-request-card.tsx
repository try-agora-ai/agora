import type { RoomEvent } from "@agora/contracts";
import { CircleAlert, CircleCheck, KeyRound, OctagonPause, TimerOff, Wrench, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, decideApproval, startOwnToolAccount } from "@/lib/api.ts";
import { approvalAfter } from "@/lib/approvals.ts";
import { formatDate, formatTime } from "@/lib/date-format.ts";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";

type Request = Extract<RoomEvent, { type: "approval.requested" }>;
type Props = {
  request: Request;
  roomId: string;
  client: ApiClient;
  agentName: string;
  requesterName: string;
  refresh: () => Promise<boolean>;
  onSignedOut: () => void;
  navigate: (url: string) => void;
  events: RoomEvent[];
  names: ReadonlyMap<string, string>;
  /** Who is looking: only who asked for the run connects their account or dismisses the request. */
  userId: string;
};
const time = (at: string) => formatTime(new Date(at));

type State = "pending" | "connected" | "dismissed" | "expired" | "notNeeded";
const LOOK: Record<State, { label: string; variant: "accent" | "secondary" | "outline"; icon: typeof KeyRound }> = {
  pending: { label: "Waiting for an account", variant: "accent", icon: KeyRound },
  connected: { label: "Connected", variant: "secondary", icon: CircleCheck },
  dismissed: { label: "Dismissed", variant: "outline", icon: X },
  expired: { label: "Expired", variant: "outline", icon: TimerOff },
  notNeeded: { label: "Not needed", variant: "outline", icon: OctagonPause },
};

/**
 * #626 (ADR-0078): the run paused because the person who asked for it has no account of their own on a personal Tool.
 * They connect it, which lets the run go on, or dismiss the request; everyone else sees it wait, without an action.
 */
export function AccountRequestCard({
  request,
  roomId,
  client,
  agentName,
  requesterName,
  userId,
  events,
  names,
  refresh,
  onSignedOut,
  navigate,
}: Props) {
  const projected = approvalAfter(request, events);
  const state: State =
    projected.state === "pending" || projected.state === "expired" || projected.state === "notNeeded"
      ? projected.state
      : projected.state === "declined"
        ? "dismissed"
        : "connected";
  const pending = state === "pending";
  const asker = request.payload.requestedBy === userId;
  const { toolName, operation, expiresAt } = request.payload;
  const without = `${agentName} answers without ${toolName}`;
  const status =
    state === "pending"
      ? `Expires on ${formatDate(new Date(expiresAt))} at ${time(expiresAt)}`
      : state === "connected"
        ? `${requesterName} connected their account at ${time(projected.decidedAt ?? request.createdAt)}`
        : state === "dismissed"
          ? `Dismissed by ${requesterName} at ${time(projected.decidedAt ?? request.createdAt)} · ${without}`
          : state === "expired"
            ? `Expired on ${formatDate(new Date(expiresAt))} at ${time(expiresAt)} · ${without}`
            : // The stop that made it not needed says who stopped the run.
              `Not needed: ${names.get(String(projected.stoppedBy)) ?? "Unknown person"} stopped ${agentName}.`;
  const look = LOOK[state];
  const StatusIcon = look.icon;
  const [busy, setBusy] = useState(false);
  const dismissal = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    setBusy(true);
    setError(null);
    const result = await startOwnToolAccount(client, request.payload.toolId);
    if (result.ok) return navigate(result.value.authorizationUrl);
    setBusy(false);
    if (result.failure === "unauthenticated") return onSignedOut();
    setError(
      result.failure === "refused"
        ? `${toolName} can't be connected right now. Try again in a few minutes.`
        : "Couldn't start connecting. Try again.",
    );
  }

  async function dismiss() {
    setBusy(true);
    setError(null);
    // A retry after no answer sends the same decision again, which the server takes once.
    dismissal.current ??= crypto.randomUUID();
    const result = await decideApproval(client, roomId, request.payload.approvalId, {
      eventId: dismissal.current,
      decision: "decline",
    });
    if (!result.ok && result.failure === "unauthenticated") return onSignedOut();
    // Read again either way: a request expired or decided meanwhile shows as it is, and an alert only stays pending.
    const refreshed = await refresh();
    if (result.ok && refreshed) return;
    setBusy(false);
    setError(result.ok ? "Couldn't refresh the request." : "Couldn't dismiss the request. Try again.");
  }

  return (
    <article
      aria-label={`${agentName} account request`}
      data-state={state}
      className="ml-10 flex w-135 max-w-[calc(100%-2.5rem)] shrink-0 flex-col gap-3 rounded-lg border border-border bg-background p-4 data-[state=pending]:border-primary"
    >
      <header className="flex flex-wrap items-center gap-2">
        <Avatar kind="agent" name={agentName} />
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2 text-13 leading-5">
            <strong className="font-medium">{agentName}</strong>
            <Badge variant="agent">Agent</Badge>
            <span className="text-muted-foreground">needs an account</span>
          </div>
          <p className="text-xs leading-normal text-muted-foreground">
            Asked by {requesterName} at {time(request.createdAt)}
          </p>
        </div>
        {/* The state's look, as a test reads it (#464). */}
        <span data-look={look.variant} className="contents">
          <Badge variant={look.variant}>{look.label}</Badge>
        </span>
      </header>
      <div className="flex flex-wrap items-center gap-1.5 text-13 leading-5">
        <Wrench aria-hidden className="size-3.5 text-muted-foreground" />
        <strong className="font-medium">{toolName}</strong>
        <span className="text-muted-foreground">·</span>
        <strong className="font-medium wrap-anywhere">{operation}</strong>
      </div>
      {pending && (
        <p className="text-13 leading-5">
          {asker
            ? `${toolName} acts with your own account, which you haven't connected. Connect it and ${agentName} goes on.`
            : `${toolName} acts with ${requesterName}'s own account. Waiting for them to connect it.`}
        </p>
      )}
      <p role="status" className="flex items-start gap-1.5 text-xs leading-normal text-muted-foreground">
        <StatusIcon aria-hidden className="size-3.5 shrink-0" />
        {status}
      </p>
      {error && pending && (
        <p role="alert" className="flex items-center gap-1.5 text-xs leading-normal text-destructive">
          <CircleAlert role="img" aria-label="Warning" className="size-3.5 shrink-0" />
          {error}
        </p>
      )}
      {pending && asker && (
        <footer className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void dismiss()}>
            Dismiss
          </Button>
          <Button disabled={busy} aria-busy={busy} onClick={() => void connect()}>
            Connect your account
          </Button>
        </footer>
      )}
    </article>
  );
}

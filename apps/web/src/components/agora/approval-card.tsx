import type { RoomEvent } from "@agora/contracts";
import {
  Ban,
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  LoaderCircle,
  OctagonPause,
  TimerOff,
  TriangleAlert,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, decideApproval } from "@/lib/api.ts";
import { type ApprovalState, approvalAfter } from "@/lib/approvals.ts";
import { formatDate, formatTime } from "@/lib/date-format.ts";
import { cn } from "@/lib/utils.ts";
import { AccountRequestCard } from "./account-request-card.tsx";
import { ApprovalArgument } from "./approval-argument.tsx";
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
  events: RoomEvent[];
  names: ReadonlyMap<string, string>;
  viewer: "member" | "reader";
  /** #693: who is looking: a write with a person's own account is decided by that person alone. */
  userId: string;
  /** #626: to the Tool's server, where the person connects their own account. */
  navigate: (url: string) => void;
};
const time = (at: string) => formatTime(new Date(at));

/** #493: an interruption, by whether the Tool was called first, when the Room was told. */
const INTERRUPTED: Partial<Record<string, string>> = {
  true: "interrupted after it was called, so check whether it happened in",
  false: "interrupted before it was called, so nothing was done in",
};

const LOOK: Record<
  ApprovalState,
  { label: string; variant: "accent" | "secondary" | "outline" | "destructive"; icon: typeof Clock }
> = {
  pending: { label: "Awaiting approval", variant: "accent", icon: Clock },
  approved: { label: "Approved", variant: "secondary", icon: Check },
  running: { label: "Running", variant: "outline", icon: LoaderCircle },
  done: { label: "Done", variant: "secondary", icon: CircleCheck },
  failed: { label: "Failed", variant: "destructive", icon: CircleAlert },
  interrupted: { label: "Interrupted", variant: "destructive", icon: TriangleAlert },
  notAllowed: { label: "Not allowed", variant: "outline", icon: Ban },
  declined: { label: "Declined", variant: "outline", icon: X },
  expired: { label: "Expired", variant: "outline", icon: TimerOff },
  notNeeded: { label: "Not needed", variant: "outline", icon: OctagonPause },
};

/**
 * Conversation / Approval card (design/380-approvals), at the request's immutable position in the Room log; #626: a
 * request for the requester's own account has a card of its own.
 */
export function ApprovalCard(props: Props) {
  return props.request.payload.needsAccount ? <AccountRequestCard {...props} /> : <WriteApprovalCard {...props} />;
}

function WriteApprovalCard({
  request,
  roomId,
  client,
  agentName,
  requesterName,
  viewer,
  userId,
  events,
  names,
  refresh,
  onSignedOut,
}: Props) {
  const projected = approvalAfter(request, events);
  // #693 (D2, ADR-0078): a member decides, unless the write uses someone's own account, which only they decide.
  const owner = request.payload.accountOwner;
  const decides = viewer === "member" && (owner === undefined || owner === userId);
  const [expired, setExpired] = useState(false);
  const { decidedBy, decidedAt, finishedAt, stoppedBy, toolCalled } = projected;
  const state = expired && projected.state === "pending" ? "expired" : projected.state;
  const pending = state === "pending";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [pending]);
  const minutesLeft = Math.max(0, Math.ceil((Date.parse(request.payload.expiresAt) - now) / 60_000));
  const remaining = minutesLeft > 60 ? `${Math.ceil(minutesLeft / 60)} h` : `${minutesLeft} min`;
  const ttlMinutes = Math.ceil((Date.parse(request.payload.expiresAt) - Date.parse(request.createdAt)) / 60_000);
  const duration = ttlMinutes >= 60 && ttlMinutes % 60 === 0 ? `${ttlMinutes / 60} h` : `${ttlMinutes} min`;
  const by = `Approved by ${names.get(decidedBy ?? "") ?? "Unknown person"} at ${time(decidedAt ?? request.createdAt)}`;
  const expiry = formatDate(new Date(request.payload.expiresAt));
  const status =
    state === "pending"
      ? `Expires in ${remaining} · ${expiry} at ${time(request.payload.expiresAt)}`
      : state === "approved"
        ? `${by} · waiting to run`
        : state === "running"
          ? `${by} · running in ${request.payload.toolName}…`
          : state === "done"
            ? `${by} · done in ${request.payload.toolName} at ${time(finishedAt ?? request.createdAt)}`
            : state === "failed"
              ? `${by} · ${request.payload.toolName} returned an error, so nothing was done`
              : state === "interrupted"
                ? `${by} · ${INTERRUPTED[String(toolCalled)] ?? "interrupted, so it may or may not have happened in"} ${request.payload.toolName}`
                : state === "notAllowed"
                  ? `${by} · No longer allowed in this Room, so it didn't run`
                  : state === "declined"
                    ? `Declined by ${names.get(decidedBy ?? "") ?? "Unknown person"} at ${time(decidedAt ?? request.createdAt)}`
                    : state === "expired"
                      ? `Expired on ${expiry} at ${time(request.payload.expiresAt)} · no one decided in ${duration}`
                      : `Not needed: ${names.get(stoppedBy ?? "") ?? "Unknown person"} stopped ${agentName}.`;
  const look = LOOK[state];
  const StatusIcon = look.icon;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const attempt = useRef<{ eventId: string; decision: "approve" | "decline" } | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function decide(decision: "approve" | "decline") {
    if (sending.current || !pending || !decides) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    attempt.current ??= { eventId: crypto.randomUUID(), decision };
    const result = await decideApproval(client, roomId, request.payload.approvalId, attempt.current);
    if (result.ok) {
      if (!(await refresh())) {
        setNeedsRefresh(true);
        setError("Decision sent. Couldn't refresh the request.");
      }
      return;
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    if (result.failure === "refused" && result.code === "approval_expired") {
      setExpired(true);
      setError("Your approval arrived after the request expired, so it wasn't used. Nothing was done.");
      await refresh();
      return;
    }
    if (result.failure === "refused" && result.code === "approval_not_pending") {
      if (!(await refresh())) {
        setNeedsRefresh(true);
        setError("Couldn't refresh the request.");
      }
      return;
    }
    setUncertain(result.failure === "unreachable" || result.failure === "unexpected");
    if (result.failure !== "unreachable" && result.failure !== "unexpected") attempt.current = null;
    setError(
      result.failure === "refused" && result.code === "not_found"
        ? "Room not found."
        : "Couldn't send the decision. Try again.",
    );
    sending.current = false;
    setBusy(false);
  }
  return (
    <article
      aria-label={`${agentName} approval request`}
      data-state={state}
      className="ml-10 flex w-135 max-w-[calc(100%-(--spacing(10)))] shrink-0 flex-col gap-3 rounded-lg border border-border bg-background p-4 data-[state=pending]:border-primary"
    >
      <header className="flex flex-wrap items-center gap-2">
        <Avatar kind="agent" agentId={request.author.id} name={agentName} />
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2 text-13 leading-5">
            <strong className="font-medium">{agentName}</strong>
            <Badge variant="agent">Agent</Badge>
            <span className="text-muted-foreground">asks to use a Tool</span>
          </div>
          <p className="text-xs leading-normal text-muted-foreground">
            Asked by {requesterName} at {time(request.createdAt)}
          </p>
        </div>
        <Badge variant={look.variant}>{look.label}</Badge>
      </header>
      <div className="flex flex-wrap items-center gap-1.5 text-13 leading-5">
        <Wrench aria-hidden className="size-3.5 text-muted-foreground" />
        <strong className="font-medium">{request.payload.toolName}</strong>
        <span className="text-muted-foreground">·</span>
        <strong className="font-medium wrap-anywhere">{request.payload.operation}</strong>
        {request.payload.toolAccountName !== undefined && (
          <span className="text-xs leading-normal text-muted-foreground wrap-anywhere">
            as {request.payload.toolAccountName}
          </span>
        )}
      </div>
      <dl className="flex min-w-0 flex-col gap-2 rounded-md bg-muted p-3">
        {Object.entries(request.payload.args).map(([name, value]) => (
          <ApprovalArgument key={name} name={name} value={value} />
        ))}
      </dl>
      {pending && (
        <p className="text-xs leading-normal text-muted-foreground">Approving runs this once, exactly as shown.</p>
      )}
      <p
        role="status"
        className={cn(
          "flex items-start gap-1.5 text-xs leading-normal text-muted-foreground",
          look.variant === "destructive" && "text-destructive",
        )}
      >
        <StatusIcon aria-hidden className="size-3.5 shrink-0" />
        {status}
      </p>
      {error && (pending || expired) && (
        <div className="flex flex-col items-start gap-1">
          <p role="alert" className="flex items-center gap-1.5 text-xs leading-normal text-destructive">
            <CircleAlert role="img" aria-label="Warning" className="size-3.5 shrink-0" />
            {error}
          </p>
          {uncertain && (
            <Button
              variant="link"
              disabled={busy}
              onClick={() => attempt.current && void decide(attempt.current.decision)}
            >
              Try again
            </Button>
          )}
          {needsRefresh && (
            <Button
              variant="link"
              onClick={async () => {
                if (await refresh()) {
                  setNeedsRefresh(false);
                  setError(null);
                }
              }}
            >
              Refresh request
            </Button>
          )}
        </div>
      )}
      {pending &&
        (decides ? (
          <footer className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy || uncertain} onClick={() => void decide("decline")}>
              Decline
            </Button>
            <Button disabled={busy || uncertain} aria-busy={busy} onClick={() => void decide("approve")}>
              Approve
            </Button>
          </footer>
        ) : (
          <p className="text-xs leading-normal text-muted-foreground">
            {viewer === "member"
              ? `This action uses ${names.get(owner ?? "") ?? "someone"}'s own account: only they approve or decline it.`
              : "Members of the Room approve or decline. Join to decide."}
          </p>
        ))}
    </article>
  );
}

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
  X,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type ApiClient, decideApproval } from "@/lib/api.ts";
import { countdown, humanize, previewOf } from "@/lib/approval-preview.ts";
import { type ApprovalState, approvalAfter } from "@/lib/approvals.ts";
import { formatDate, formatTime } from "@/lib/date-format.ts";
import { cn } from "@/lib/utils.ts";
import { AccountRequestCard } from "./account-request-card.tsx";
import { ApprovalArgument } from "./approval-argument.tsx";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { CatalogMark } from "./catalog-mark.tsx";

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

/** Launch pack: the time left, to the second in the last hour, and to the minute before. */
function useTimeLeft(expiresAt: string, running: boolean): number {
  const [now, setNow] = useState(Date.now);
  const left = Date.parse(expiresAt) - now;
  const fine = left <= 3_600_000;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), fine ? 1_000 : 60_000);
    return () => clearInterval(timer);
  }, [running, fine]);
  return left;
}

/** The time left as the card says it: whole hours above one, then minutes and seconds (`countdown`). */
function remainingText(ms: number): string {
  if (ms > 3_600_000) return `${Math.ceil(ms / 3_600_000)} h`;
  // The last hour, to the second: "60 min 00 s" at its start.
  return ms >= 3_600_000 ? "60 min 00 s" : countdown(ms);
}

const SCOPE_TEXT = { room: "always allowed in this Room", everywhere: "always allowed in every Room" } as const;

/**
 * Launch pack: what the action will do, before anyone decides it: the Tool with its integration's mark, the operation in
 * words with its exact name, the message as it will be sent when there is one, every other argument whole under a
 * readable label, and the raw JSON a click away.
 */
function ActionPreview({
  request,
  names,
  userId,
}: {
  request: Request;
  names: ReadonlyMap<string, string>;
  userId: string;
}) {
  const { toolName, toolServer, operation, args, toolAccountName, accountOwner } = request.payload;
  const preview = previewOf(args);
  // #1401: the account that acts: on a personal Tool the requester's own, never the one that connected the Tool.
  const account =
    accountOwner === undefined
      ? toolAccountName
      : accountOwner === userId
        ? "your own account"
        : `${names.get(accountOwner) ?? "someone"}'s own account`;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-13 leading-5">
        <CatalogMark id={toolServer ?? null} />
        <strong className="font-medium">{toolName}</strong>
        <span className="text-muted-foreground">·</span>
        <strong className="font-medium">{humanize(operation)}</strong>
        <code className="rounded-sm bg-muted px-1 text-xs leading-normal text-muted-foreground wrap-anywhere">
          {operation}
        </code>
        {account !== undefined && (
          <span className="text-xs leading-normal text-muted-foreground wrap-anywhere">as {account}</span>
        )}
      </div>
      {preview.body && (
        <figure aria-label={`${preview.body.label} as it will be sent`} className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-xs leading-normal font-medium text-muted-foreground">
            {preview.body.label}, as it will be sent
          </figcaption>
          <blockquote className="max-h-60 overflow-auto rounded-md border-l-2 border-primary bg-muted px-3 py-2 text-13 leading-5 whitespace-pre-wrap wrap-anywhere">
            {preview.body.text}
          </blockquote>
        </figure>
      )}
      {preview.fields.length > 0 && (
        <dl className="flex min-w-0 flex-col gap-2 rounded-md bg-muted p-3">
          {preview.fields.map((field) => (
            <ApprovalArgument key={field.name} name={field.name} label={field.label} value={field.value} />
          ))}
        </dl>
      )}
      <details className="text-xs leading-normal text-muted-foreground">
        <summary className="cursor-pointer select-none">Raw arguments</summary>
        <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap wrap-anywhere">
          {JSON.stringify(args, null, 2)}
        </pre>
      </details>
    </>
  );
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
  const { decidedBy, decidedAt, finishedAt, stoppedBy, toolCalled, reason, alwaysAllowed, byRule, byLevel } = projected;
  const state = expired && projected.state === "pending" ? "expired" : projected.state;
  const pending = state === "pending";
  const left = useTimeLeft(request.payload.expiresAt, pending);
  const ttlMinutes = Math.ceil((Date.parse(request.payload.expiresAt) - Date.parse(request.createdAt)) / 60_000);
  const duration = ttlMinutes >= 60 && ttlMinutes % 60 === 0 ? `${ttlMinutes / 60} h` : `${ttlMinutes} min`;
  const decider = names.get(decidedBy ?? "") ?? "Unknown person";
  const by = byLevel
    ? // ADR-0168: the Owner who set the level may not be in the Room, whose names the card knows.
      `Ran without approval · Read and write, set by ${names.get(decidedBy ?? "") ?? "an Owner"}`
    : byRule
      ? `Auto-approved by rule from ${decider}`
      : `Approved by ${decider} at ${time(decidedAt ?? request.createdAt)}${alwaysAllowed ? ` · ${SCOPE_TEXT[alwaysAllowed]}` : ""}`;
  const expiry = formatDate(new Date(request.payload.expiresAt));
  const status =
    state === "pending"
      ? `Expires in ${remainingText(left)} · ${expiry} at ${time(request.payload.expiresAt)}`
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
                    ? `Declined by ${decider} at ${time(decidedAt ?? request.createdAt)}`
                    : state === "expired"
                      ? `Expired on ${expiry} at ${time(request.payload.expiresAt)} · no one decided in ${duration}`
                      : `Not needed: ${names.get(stoppedBy ?? "") ?? "Unknown person"} stopped ${agentName}.`;
  const look = LOOK[state];
  const StatusIcon = look.icon;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  type Attempt =
    | { eventId: string; decision: "approve"; alwaysAllow?: "room" | "everywhere" }
    | { eventId: string; decision: "decline"; reason?: string };
  const attempt = useRef<Attempt | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Launch pack: the step a decision is in before it is sent: asking why for a decline, or where to always allow.
  const [step, setStep] = useState<"choose" | "decline" | "always">("choose");
  const [why, setWhy] = useState("");
  async function decide(
    choice: { decision: "approve"; alwaysAllow?: "room" | "everywhere" } | { decision: "decline"; reason?: string },
  ) {
    if (sending.current || !pending || !decides) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    attempt.current ??= { eventId: crypto.randomUUID(), ...choice };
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
        : result.failure === "refused" && result.code === "forbidden"
          ? result.message
          : "Couldn't send the decision. Try again.",
    );
    sending.current = false;
    setBusy(false);
  }
  if (byRule || byLevel) {
    // ADR-0119, ADR-0168: nobody was asked: a compact line says which rule or level let it run, with what it did a
    // click away.
    return (
      <article
        aria-label={`${agentName} action ${byLevel ? "run without approval" : "approved by rule"}`}
        data-state={state}
        className="ml-10 flex w-135 max-w-[calc(100%-(--spacing(10)))] shrink-0 flex-col gap-2 rounded-lg border border-dashed border-border bg-background px-3 py-2"
      >
        <p role="status" className="flex flex-wrap items-center gap-1.5 text-xs leading-normal text-muted-foreground">
          <Zap aria-hidden className="size-3.5 shrink-0" />
          <span>
            {agentName} used {request.payload.toolName} · {humanize(request.payload.operation)} — {status}
          </span>
        </p>
        <details className="text-xs leading-normal">
          <summary className="cursor-pointer text-muted-foreground select-none">What it did</summary>
          <div className="mt-2 flex flex-col gap-2">
            <ActionPreview request={request} names={names} userId={userId} />
          </div>
        </details>
      </article>
    );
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
      <ActionPreview request={request} names={names} userId={userId} />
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
      {state === "declined" && reason !== undefined && (
        <p className="text-xs leading-normal wrap-anywhere">
          <span className="text-muted-foreground">Reason: </span>
          {reason}
        </p>
      )}
      {error && (pending || expired) && (
        <div className="flex flex-col items-start gap-1">
          <p role="alert" className="flex items-center gap-1.5 text-xs leading-normal text-destructive">
            <CircleAlert role="img" aria-label="Warning" className="size-3.5 shrink-0" />
            {error}
          </p>
          {uncertain && (
            <Button variant="link" disabled={busy} onClick={() => attempt.current && void decide(attempt.current)}>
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
          step === "decline" ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const text = why.trim();
                void decide(text === "" ? { decision: "decline" } : { decision: "decline", reason: text });
              }}
            >
              <label htmlFor={`why-${request.payload.approvalId}`} className="text-xs leading-normal font-medium">
                Why? (optional) {agentName} reads this and adapts.
              </label>
              <Textarea
                id={`why-${request.payload.approvalId}`}
                value={why}
                maxLength={500}
                disabled={busy || uncertain}
                onChange={(event) => setWhy(event.target.value)}
                placeholder="e.g. Use the Mobile team instead"
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setStep("choose")}>
                  Back
                </Button>
                <Button type="submit" variant="outline" disabled={busy || uncertain} aria-busy={busy}>
                  Decline
                </Button>
              </div>
            </form>
          ) : step === "always" ? (
            <fieldset aria-label="Always allow" className="flex flex-col gap-2">
              <p className="text-xs leading-normal text-muted-foreground">
                Approve now and let {agentName} {humanize(request.payload.operation).toLowerCase()} in{" "}
                {request.payload.toolName} without asking again. You can revoke it from the agent's page.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => setStep("choose")}>
                  Back
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || uncertain}
                  onClick={() => void decide({ decision: "approve", alwaysAllow: "everywhere" })}
                >
                  In every Room
                </Button>
                <Button
                  disabled={busy || uncertain}
                  onClick={() => void decide({ decision: "approve", alwaysAllow: "room" })}
                >
                  In this Room
                </Button>
              </div>
            </fieldset>
          ) : (
            <footer className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={busy || uncertain} onClick={() => setStep("decline")}>
                Decline
              </Button>
              <Button variant="outline" disabled={busy || uncertain} onClick={() => setStep("always")}>
                Always allow
              </Button>
              <Button
                disabled={busy || uncertain}
                aria-busy={busy}
                onClick={() => void decide({ decision: "approve" })}
              >
                Approve
              </Button>
            </footer>
          )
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

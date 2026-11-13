import { ROUTINE_MAX_CONSECUTIVE_FAILURES, type RoutineFiringResponse, type RoutineResponse } from "@agora/contracts";
import { ArrowRight, ChevronDown, ChevronRight, Repeat } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  deleteRoutine,
  fetchRoutineFirings,
  fetchRoutines,
  pauseRoutine,
  type Refused,
  replaceRoutineWebhook,
  resumeRoutine,
  runRoutine,
} from "@/lib/api.ts";
import { formatDateTime } from "@/lib/date-format.ts";
import { describeTrigger } from "@/lib/routine-schedule.ts";
import { Badge } from "./badge.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { Notice } from "./notice.tsx";
import { RoutineDialog, refusalText } from "./routine-dialog.tsx";
import { WebhookUrlDialog } from "./webhook-url-dialog.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Failure = Exclude<ApiFailure, "unauthenticated">;

type Props = {
  client: ApiClient;
  /** Only this agent's Routines, from the agent's page; `null` lists them all. */
  agentId: string | null;
  failureText: (failure: Failure) => string;
  onSignedOut: () => void;
  /** Drops the agent's filter. */
  onShowAll: () => void;
  onOpenRoom: (roomId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const RUN_STATUS: Record<NonNullable<RoutineFiringResponse["run"]>["status"], string> = {
  queued: "Queued",
  working: "Working",
  awaiting_approval: "Waiting for approval",
  done: "Done",
  limit_reached: "Limit reached",
  failed: "Failed",
  cancelled: "Cancelled",
};

const TRIGGER: Record<RoutineFiringResponse["trigger"], string> = {
  schedule: "Schedule",
  webhook: "Webhook",
  manual: "Run now",
};

/** How often a page with a run still queued or working reads again, to show how it ended. */
const IN_FLIGHT_POLL_MS = 3_000;

/** A firing whose run has not ended yet: what it shows will change without the person doing anything. */
const inFlight = (firing: RoutineFiringResponse | null) =>
  firing?.run?.status === "queued" || firing?.run?.status === "working";

/**
 * Reads again `IN_FLIGHT_POLL_MS` after each answer while `active`; `answer` is the last one read, so a new answer
 * schedules the next reading and the readings stop once nothing is in flight (or a reading failed).
 */
function useReadAgainWhile(active: boolean, read: () => Promise<void>, answer: unknown) {
  useEffect(() => {
    if (!active || answer === null) return;
    const timer = setTimeout(() => void read(), IN_FLIGHT_POLL_MS);
    return () => clearTimeout(timer);
  }, [active, read, answer]);
}

/** A refusal's code as words: `creator_lost_access` → "Creator lost access". */
const reasonText = (reason: string) => {
  const words = reason.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** What became of a firing: refused with its reason, or the state of the run it asked for. */
function firingOutcome(firing: RoutineFiringResponse): string {
  if (firing.status === "refused") return firing.reason ? `Refused: ${reasonText(firing.reason)}` : "Refused";
  return firing.run ? RUN_STATUS[firing.run.status] : "Requested";
}

/** The state chips of a Routine: Active or Paused, and Failing when its last firings failed. */
function routineChips(
  routine: RoutineResponse,
): Array<{ label: string; variant: "secondary" | "outline" | "destructive" }> {
  const chips: Array<{ label: string; variant: "secondary" | "outline" | "destructive" }> = [
    routine.status === "active" ? { label: "Active", variant: "secondary" } : { label: "Paused", variant: "outline" },
  ];
  const failing = routine.pausedReason === "failing" || routine.consecutiveFailures > 0;
  if (failing) {
    const count = routine.consecutiveFailures > 0 ? routine.consecutiveFailures : ROUTINE_MAX_CONSECUTIVE_FAILURES;
    chips.push({ label: `Failing (${count} in a row)`, variant: "destructive" });
  }
  return chips;
}

/** ADR-0123: Library → Routines, the person's Routines (an Owner's, the workspace's), with their state and history. */
export function RoutinesPage({ client, agentId, failureText, onSignedOut, onShowAll, onOpenRoom, banner }: Props) {
  const [routines, setRoutines] = useState<RoutineResponse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ routine: RoutineResponse | null } | null>(null);
  const [revealed, setRevealed] = useState<{ path: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<RoutineResponse | null>(null);
  const [replacing, setReplacing] = useState<RoutineResponse | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchRoutines(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) {
        setRoutines(result.value.routines);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );

  useReadAgainWhile(routines?.some((routine) => inFlight(routine.lastFiring)) ?? false, reading.load, routines);

  const replace = (next: RoutineResponse) =>
    setRoutines((listed) => listed?.map((each) => (each.id === next.id ? next : each)) ?? null);

  /** The text of a failed action, or `null` when the person was signed out. */
  const failureOf = (result: Refused | { ok: false; failure: ApiFailure }): string | null => {
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return result.failure === "refused" ? refusalText(result) : failureText(result.failure);
  };

  async function confirmRemove() {
    if (!removing) return;
    setConfirmPending(true);
    setConfirmError(null);
    const result = await deleteRoutine(client, removing.id);
    setConfirmPending(false);
    if (result.ok) {
      setRoutines((listed) => listed?.filter((each) => each.id !== removing.id) ?? null);
      setRemoving(null);
    } else setConfirmError(failureOf(result));
  }

  async function confirmReplace() {
    if (!replacing) return;
    setConfirmPending(true);
    setConfirmError(null);
    const result = await replaceRoutineWebhook(client, replacing.id);
    setConfirmPending(false);
    if (result.ok) {
      setRevealed({ path: result.value.webhookPath, name: replacing.name });
      setReplacing(null);
    } else setConfirmError(failureOf(result));
  }

  const filteredName = agentId === null ? null : (routines?.[0]?.agent.name ?? "this agent");
  const create = (
    <Button onClick={() => setDialog({ routine: null })}>
      <Repeat aria-hidden />
      New routine
    </Button>
  );

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Routines"
          description="Agents asked in a Room on a schedule or when a webhook is called, in your name."
          action={create}
        />
        {banner}
        {filteredName !== null && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{`Showing the Routines of ${filteredName}.`}</span>
            <Button variant="link" size="sm" className="h-auto p-0" onClick={onShowAll}>
              Show all routines
            </Button>
          </div>
        )}
        {routines === null ? (
          <LibraryListContent noun="routines" error={error} pending={reading.pending} onRetry={reading.retry} />
        ) : routines.length === 0 ? (
          <div className="py-16">
            <WorkEmptyState
              icon={Repeat}
              title="No routines yet"
              description="A Routine asks an agent in a Room every weekday morning, every week, or when another system calls its webhook."
            >
              {create}
            </WorkEmptyState>
          </div>
        ) : (
          <ul aria-label="Routines" className="flex flex-col border-t border-border">
            {routines.map((routine) => (
              <RoutineRow
                key={routine.id}
                routine={routine}
                client={client}
                failureOf={failureOf}
                onChanged={replace}
                onFired={() => void reading.load()}
                onEdit={() => setDialog({ routine })}
                onRemove={() => {
                  setConfirmError(null);
                  setRemoving(routine);
                }}
                onReplaceWebhook={() => {
                  setConfirmError(null);
                  setReplacing(routine);
                }}
                onOpenRoom={onOpenRoom}
                failureText={failureText}
                onSignedOut={onSignedOut}
              />
            ))}
          </ul>
        )}
      </div>
      {dialog && (
        <RoutineDialog
          open
          routine={dialog.routine}
          agentId={agentId}
          client={client}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setDialog(null)}
          onSaved={(saved, webhookPath) => {
            setDialog(null);
            setRoutines((listed) =>
              listed?.some((each) => each.id === saved.id)
                ? listed.map((each) => (each.id === saved.id ? saved : each))
                : [saved, ...(listed ?? [])],
            );
            if (webhookPath !== null) setRevealed({ path: webhookPath, name: saved.name });
          }}
        />
      )}
      <WebhookUrlDialog
        webhookPath={revealed?.path ?? null}
        routineName={revealed?.name ?? ""}
        onClose={() => setRevealed(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Delete ${removing?.name ?? "this routine"}?`}
        description="It stops running and its history goes with it. Messages it already sent stay in the Room."
        confirmLabel="Delete"
        submittingLabel="Deleting…"
        submittingText={`Deleting ${removing?.name ?? ""}…`}
        onConfirm={() => void confirmRemove()}
        submitting={confirmPending && removing !== null}
        submitError={removing === null ? null : confirmError}
      />
      <ConfirmDialog
        open={replacing !== null}
        onClose={() => setReplacing(null)}
        title={`New webhook URL for ${replacing?.name ?? "this routine"}?`}
        description="The current URL stops working at once. Update every system that calls it."
        confirmLabel="Replace URL"
        submittingLabel="Replacing…"
        submittingText="Replacing the webhook URL…"
        onConfirm={() => void confirmReplace()}
        submitting={confirmPending && replacing !== null}
        submitError={replacing === null ? null : confirmError}
      />
    </div>
  );
}

type RowProps = {
  routine: RoutineResponse;
  client: ApiClient;
  failureOf: (result: Refused | { ok: false; failure: ApiFailure }) => string | null;
  onChanged: (routine: RoutineResponse) => void;
  /** A firing was asked for: the list is read again for its last run. */
  onFired: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onReplaceWebhook: () => void;
  onOpenRoom: (roomId: string) => void;
  failureText: (failure: Failure) => string;
  onSignedOut: () => void;
};

function RoutineRow({
  routine,
  client,
  failureOf,
  onChanged,
  onFired,
  onEdit,
  onRemove,
  onReplaceWebhook,
  onOpenRoom,
  failureText,
  onSignedOut,
}: RowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  // ADR-0030: the `eventId` of Run now stays while its answer is unknown, so a retry fires once.
  const runEvent = useRef<string | null>(null);
  const paused = routine.status === "paused";

  async function toggle() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await (paused ? resumeRoutine(client, routine.id) : pauseRoutine(client, routine.id));
    setBusy(false);
    if (result.ok) onChanged(result.value);
    else setError(failureOf(result));
  }

  async function runNow() {
    runEvent.current ??= crypto.randomUUID();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await runRoutine(client, routine.id, runEvent.current);
    setBusy(false);
    if (result.ok) {
      runEvent.current = null;
      setNotice(
        result.value.status === "refused"
          ? `Not sent. ${firingOutcome(result.value)}.`
          : `Asked ${routine.agent.name} in ${routine.room.name}.`,
      );
      setHistoryKey((key) => key + 1);
      onFired();
    } else {
      if (result.failure === "refused") runEvent.current = null;
      setError(failureOf(result));
    }
  }

  const last = routine.lastFiring;
  return (
    <li className="flex flex-col gap-3 border-b border-border px-1 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="text-sm leading-5 font-semibold wrap-anywhere">{routine.name}</h2>
          <p className="flex flex-wrap items-center gap-1.5 text-13 leading-5 text-muted-foreground">
            <span>{routine.agent.name}</span>
            <ArrowRight aria-label="in" className="size-3.5" />
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0 text-13 text-muted-foreground"
              onClick={() => onOpenRoom(routine.room.id)}
            >
              {routine.room.name}
            </Button>
            <span aria-hidden>·</span>
            <span>{describeTrigger(routine.trigger)}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {routineChips(routine).map((chip) => (
              <Badge key={chip.label} variant={chip.variant}>
                {chip.label}
              </Badge>
            ))}
            {routine.nextRunAt && !paused && <span>{`Next run ${formatDateTime(new Date(routine.nextRunAt))}`}</span>}
            {last && <span>{`Last run ${formatDateTime(new Date(last.firedAt))}: ${firingOutcome(last)}`}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {routine.canEdit && (
            <Button variant="outline" size="sm" disabled={busy || paused} onClick={() => void runNow()}>
              Run now
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void toggle()}>
            {paused ? "Resume" : "Pause"}
          </Button>
          {routine.canEdit && (
            <Button variant="outline" size="sm" disabled={busy} onClick={onEdit}>
              Edit
            </Button>
          )}
          {routine.canEdit && routine.trigger.type === "webhook" && (
            <Button variant="outline" size="sm" disabled={busy} onClick={onReplaceWebhook}>
              New webhook URL
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} className="text-destructive" onClick={onRemove}>
            Delete
          </Button>
        </div>
      </div>
      {notice !== null && (
        <p role="status" className="text-13 leading-5">
          {notice}
        </p>
      )}
      {error !== null && <Notice>{error}</Notice>}
      <div>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((open) => !open)}
        >
          {historyOpen ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          History
        </Button>
        {historyOpen && (
          <RoutineHistory
            key={historyKey}
            client={client}
            routineId={routine.id}
            failureText={failureText}
            onSignedOut={onSignedOut}
          />
        )}
      </div>
    </li>
  );
}

function RoutineHistory({
  client,
  routineId,
  failureText,
  onSignedOut,
}: {
  client: ApiClient;
  routineId: string;
  failureText: (failure: Failure) => string;
  onSignedOut: () => void;
}) {
  const [firings, setFirings] = useState<RoutineFiringResponse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchRoutineFirings(client, routineId, signal), [client, routineId]),
    (result) => {
      if (result.ok) {
        setFirings(result.value.firings);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );
  useReadAgainWhile(firings?.some(inFlight) ?? false, reading.load, firings);
  if (error !== null) {
    return <Notice action={{ label: "Try again", onClick: () => void reading.retry() }}>{error}</Notice>;
  }
  if (firings === null) {
    return (
      <p role="status" className="px-2 py-2 text-13 text-muted-foreground">
        Loading history…
      </p>
    );
  }
  if (firings.length === 0) {
    return <p className="px-2 py-2 text-13 text-muted-foreground">It hasn't run yet.</p>;
  }
  return (
    <table className="mt-1 w-full text-left text-13 leading-5">
      <thead className="text-muted-foreground">
        <tr>
          <th className="py-1 pr-4 font-normal">When</th>
          <th className="py-1 pr-4 font-normal">Trigger</th>
          <th className="py-1 font-normal">Result</th>
        </tr>
      </thead>
      <tbody>
        {firings.map((firing) => (
          <tr key={firing.id} className="border-t border-border">
            <td className="py-1.5 pr-4">
              <time dateTime={firing.firedAt}>{formatDateTime(new Date(firing.firedAt))}</time>
            </td>
            <td className="py-1.5 pr-4">{TRIGGER[firing.trigger]}</td>
            <td className={firing.status === "refused" ? "py-1.5 text-destructive" : "py-1.5"}>
              {firingOutcome(firing)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

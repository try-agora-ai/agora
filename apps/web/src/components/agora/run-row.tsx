import type { WorkspaceRunsResponse } from "@agora/contracts";
import { Hash } from "lucide-react";
import { PROVIDER_AUTH_FAILURE } from "@/lib/model-failure.ts";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";

type Run = WorkspaceRunsResponse["runs"][number];

/**
 * The columns of the list, header and rows alike, with the widths of the design. #300: Gate and Checker narrowed the
 * rest, and the gap went from 16 to 12, to fit 1440.
 */
export const RUN_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_--spacing(30)_--spacing(28)_--spacing(16)_--spacing(10)_--spacing(22)_--spacing(16)_--spacing(32)_--spacing(22)_--spacing(22)] items-center gap-3 px-3";

type Look = { label: string; variant: "secondary" | "outline" | "destructive" };

const RUN_STATE: Record<Run["status"], Look> = {
  queued: { label: "Queued", variant: "outline" },
  working: { label: "Working", variant: "outline" },
  // #386 (P13 of epic #4).
  awaiting_approval: { label: "Awaiting approval", variant: "outline" },
  done: { label: "Done", variant: "secondary" },
  limit_reached: { label: "Stopped", variant: "outline" },
  failed: { label: "Failed", variant: "destructive" },
  cancelled: { label: "Cancelled", variant: "outline" },
};

/** A run's state, as its Badge says it; #626: one paused for who asked to connect their own account says so. */
export const runState = (run: Pick<Run, "status" | "waitingForAccount">): Look =>
  // Only a run awaiting an approval waits for an account.
  run.waitingForAccount ? { ...RUN_STATE.awaiting_approval, label: "Waiting for an account" } : RUN_STATE[run.status];

/** #300: the gate's decision about the reply, `null` before it decides: Released, Redone ×n or Held. */
function gateLook(gate: Run["gate"]): Look | null {
  if (gate === null) return null;
  if (gate.decision === "released") return { label: "Released", variant: "secondary" };
  if (gate.decision === "redone") return { label: `Redone ×${gate.redoCount}`, variant: "outline" };
  return { label: "Held", variant: "destructive" };
}

/** #300: the checker's verdict, `null` before it answers or when the run posted nothing. */
const CHECKER: Record<NonNullable<Run["checker"]>, Look> = {
  passed: { label: "Not flagged", variant: "secondary" },
  flagged: { label: "Flagged", variant: "destructive" },
  failed: { label: "Error", variant: "outline" },
};

/** A decision as a Badge, or a dash while there is none. */
function Decision({ look }: { look: Look | null }) {
  return (
    <span className="flex min-w-0 items-center">
      {look === null ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <Badge variant={look.variant}>{look.label}</Badge>
      )}
    </span>
  );
}

/** pen.dev: "1m 12s", "18s", "1h 4m"; a run not finished yet has no duration. */
function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** pen.dev: "860", "12.4k", "1.2M". */
function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** A run's estimated cost, in dollars with four decimals: "$0.0318" (ADR-0036 keeps it in millionths). */
export const formatRunCost = (costMicroUsd: number) => `$${(costMicroUsd / 1_000_000).toFixed(4)}`;

/** pen.dev: "$5.06" from a dollar up; under it, four decimals, as a run's ("$0.0042"); nothing spent, "$0.00". */
export const formatTotalCost = (costMicroUsd: number) =>
  costMicroUsd === 0 || costMicroUsd >= 1_000_000
    ? `$${(costMicroUsd / 1_000_000).toFixed(2)}`
    : formatRunCost(costMicroUsd);

/**
 * Why a run stopped, failed or did not post, in the words of its code: "step limit", "model refused"; none if it posted.
 * #1157: a model that could not be reached for a reason the runtime named failed on Agora's own auth with its provider,
 * and says so, not "model refused"; a run without a reason, as every run before #1157, reads as it did.
 */
export const outcomeText = (run: Run) => {
  if (run.outcome === null || run.outcome === "posted") return null;
  if (run.modelFailureReason !== null) return PROVIDER_AUTH_FAILURE;
  return run.outcome.replaceAll("_", " ");
};

/**
 * Why a run stopped, failed or did not post, in the words of its code (`outcomeText`). #233: and its
 * links with "Try again": "retry" on the run it launched, "tried again" on the run it repeats, each with the other's
 * id on hover; a retry tried again in turn has both.
 */
function reasonOf(run: Run): { text: string; title?: string } | null {
  const outcome = outcomeText(run);
  const text = outcome === null ? [] : [outcome];
  const title: string[] = [];
  if (run.retryOf !== null) {
    text.push("retry");
    title.push(`Retry of ${run.retryOf}`);
  }
  if (run.retriedBy !== null) {
    text.push("tried again");
    title.push(`Tried again as ${run.retriedBy}`);
  }
  if (text.length === 0) return null;
  return title.length === 0 ? { text: text.join(" · ") } : { text: text.join(" · "), title: title.join(" · ") };
}

/**
 * pen.dev: Agents / Run row (State=Default), one run of Manage → Runs (#22): the agent with its version and model, the
 * Room, who asked, how long it took, its steps, tokens (input / output), estimated cost, and how it ended, with the
 * reason under the state. #300: what the gate and the checker decided; the row opens the run's detail, and stays
 * marked while it is open.
 */
export function RunRow({ run, open, onOpen }: { run: Run; open: boolean; onOpen: () => void }) {
  const state = runState(run);
  const reason = reasonOf(run);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          RUN_COLUMNS,
          "h-13 w-full rounded-md text-left text-13 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring",
          open && "bg-muted hover:bg-muted",
        )}
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-medium">{run.agentName}</span>
          <span className="truncate text-xs text-muted-foreground">{`v${run.agentVersion} · ${run.model}`}</span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{run.roomName}</span>
        </span>
        <span className="truncate">{run.requesterName}</span>
        <span>{formatDuration(run.durationMs)}</span>
        <span>{run.steps}</span>
        <span>{`${formatTokens(run.inputTokens)} / ${formatTokens(run.outputTokens)}`}</span>
        <span className="font-medium">{formatRunCost(run.costMicroUsd)}</span>
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <Badge variant={state.variant}>{state.label}</Badge>
          {reason && (
            <span title={reason.title} className="max-w-full truncate text-xs text-muted-foreground">
              {reason.text}
            </span>
          )}
        </span>
        <Decision look={gateLook(run.gate)} />
        <Decision look={run.checker === null ? null : CHECKER[run.checker]} />
      </button>
    </li>
  );
}

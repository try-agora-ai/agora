import type { WorkspaceRunsResponse } from "@agora/contracts";
import { Hash } from "lucide-react";
import { Badge } from "./badge.tsx";

type Run = WorkspaceRunsResponse["runs"][number];

/** The columns of the list, header and rows alike, with the widths of the design. */
export const RUN_COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_144px_128px_72px_48px_104px_72px_176px] items-center gap-4 px-3";

const STATE: Record<Run["status"], { label: string; variant: "secondary" | "outline" | "destructive" }> = {
  queued: { label: "Queued", variant: "outline" },
  working: { label: "Working", variant: "outline" },
  done: { label: "Done", variant: "secondary" },
  limit_reached: { label: "Stopped", variant: "outline" },
  failed: { label: "Failed", variant: "destructive" },
  cancelled: { label: "Cancelled", variant: "outline" },
};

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

/**
 * Why a run stopped, failed or did not post, in the words of its code: "step limit", "model refused". #233: and its
 * links with "Try again": "retry" on the run it launched, "tried again" on the run it repeats, each with the other's
 * id on hover; a retry tried again in turn has both.
 */
function reasonOf(run: Run): { text: string; title?: string } | null {
  const text = run.outcome === null || run.outcome === "posted" ? [] : [run.outcome.replaceAll("_", " ")];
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
 * Room, who asked, how long it took, its steps, tokens (input / output), estimated cost, and how it ended.
 */
export function RunRow({ run }: { run: Run }) {
  const state = STATE[run.status];
  const reason = reasonOf(run);
  return (
    <li className={`${RUN_COLUMNS} h-13 text-13`}>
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
      <span className="flex min-w-0 items-center gap-2">
        <Badge variant={state.variant}>{state.label}</Badge>
        {reason && (
          <span title={reason.title} className="truncate text-xs text-muted-foreground">
            {reason.text}
          </span>
        )}
      </span>
    </li>
  );
}

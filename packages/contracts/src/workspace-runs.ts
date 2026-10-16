import { z } from "zod";
import { AgentId, RoomId, RunId, UserId } from "./ids.ts";

// #22: the Owner's Runs, in Manage. Apart from `runs.ts`, which the workflows import and must stay free of Zod.

const RunStatus = z.enum(["queued", "working", "done", "limit_reached", "failed"]);

/** How a finished run ended, as `run.outcome` keeps it: a closed list of codes, never the provider's words. */
const RunOutcome = z.enum([
  "posted",
  "requester_lost_access",
  "agent_not_in_room",
  "held",
  "step_limit",
  "active_time_limit",
  "cost_limit",
  "model_unavailable",
  "model_refused",
  "timeout",
  "unexpected_error",
]);

/**
 * Where a page of runs starts: right after the run asked for at that time with that id, newest first. The `next` of
 * the page before, as it came.
 */
export const RUNS_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(run_[0-9a-f-]{36})$/;

/**
 * Query of `GET /runs`: the runs asked for from `from` (included) to `to` (not), of one Room, one agent or one state,
 * `limit` at a time.
 */
export const WorkspaceRunsQuery = z.strictObject({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  roomId: RoomId.optional(),
  agentId: AgentId.optional(),
  status: RunStatus.optional(),
  before: z.string().regex(RUNS_CURSOR, { error: "Expected the next of a page of runs" }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type WorkspaceRunsQuery = z.infer<typeof WorkspaceRunsQuery>;

/**
 * Response of `GET /runs`, only for Owners (#22): the workspace's runs, newest first, each with who asked, its agent's
 * version and model, how it ended and what it spent; never anything of the conversation. The cost is an estimate,
 * the tokens priced by the model's table, in whole millionths of a dollar (ADR-0036). `total` is of every run that
 * passes the filter, not of the page; `next` is where the next page starts, or `null` on the last one.
 */
export const WorkspaceRunsResponse = z.strictObject({
  runs: z.array(
    z.strictObject({
      id: RunId,
      roomId: RoomId,
      roomName: z.string(),
      agentId: AgentId,
      agentName: z.string(),
      agentVersion: z.number().int().positive(),
      model: z.string(),
      requestedBy: UserId,
      requesterName: z.string(),
      status: RunStatus,
      outcome: RunOutcome.nullable(),
      createdAt: z.iso.datetime(),
      finishedAt: z.iso.datetime().nullable(),
      /** From when it was asked for to its end, its wait in the agent's queue included. */
      durationMs: z.number().int().min(0).nullable(),
      activeMs: z.number().int().min(0),
      steps: z.number().int().min(0),
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      costMicroUsd: z.number().int().min(0),
    }),
  ),
  next: z.string().regex(RUNS_CURSOR).nullable(),
  total: z.strictObject({ count: z.number().int().min(0), costMicroUsd: z.number().int().min(0) }),
});
export type WorkspaceRunsResponse = z.infer<typeof WorkspaceRunsResponse>;

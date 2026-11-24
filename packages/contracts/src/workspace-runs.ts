import { z } from "zod";
import { AgentId, RoomId, RunId, UserId } from "./ids.ts";

// #22: the Owner's Runs, in Manage. Apart from `runs.ts`, which the workflows import and must stay free of Zod.

// #386: `awaiting_approval`, a run paused on a write until a person of the Room decides it.
const RunStatus = z.enum(["queued", "working", "awaiting_approval", "done", "limit_reached", "failed", "cancelled"]);

/** How a finished run ended, as `run.outcome` keeps it: a closed list of codes, never the provider's words. */
const RunOutcome = z.enum([
  "posted",
  "requester_lost_access",
  "agent_not_in_room",
  "held",
  "step_limit",
  "active_time_limit",
  "cost_limit",
  // ADR-0151: the workspace ran out of credits.
  "credit_limit",
  // #1349 (ADR-0152): the workspace's plan is held.
  "plan_held",
  // #1369 (ADR-0164): the agent reached a `hard` credit cap.
  "agent_cap",
  "model_unavailable",
  "model_refused",
  "timeout",
  "unexpected_error",
  "permissions_changed",
  "held_by_gate",
  "partial_posted",
  "nothing_posted",
  // #387: a person stopped the run, or removed it from the queue before it started.
  "stopped",
  "removed_from_queue",
]);

/**
 * #1157: why the model could not be reached, before any answer of the provider: Agora could not read, store, renew or
 * derive its credential, or the provider is not configured. A closed list of the runtime's codes, never its words.
 */
const ModelFailureReason = z.enum([
  "credential_read",
  "credential_store",
  "oauth_refresh",
  "oauth_auth",
  "api_key_auth",
  "not_configured",
]);

/**
 * Where a page of runs starts: right after the run asked for at that time with that id, newest first. The `next` of
 * the page before, as it came.
 */
export const RUNS_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(run_\S+)$/;

/** A real instant, written as `toISOString` writes it: `Date` would read February 30th as March 2nd. */
const isExactInstant = (iso: string) => {
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && date.toISOString() === iso;
};

// The shape alone lets through an impossible date or a malformed id, which the database then refuses with a 500.
const RunsCursor = z.string().refine(
  (cursor) => {
    const [, createdAt, id] = RUNS_CURSOR.exec(cursor) ?? [];
    return createdAt !== undefined && id !== undefined && isExactInstant(createdAt) && RunId.safeParse(id).success;
  },
  { error: "Expected the next of a page of runs" },
);

/**
 * Query of `GET /runs`: the runs asked for from `from` (included) to `to` (not), of one Room, one agent, one state or,
 * #311, one decision of the gate or the checker, `limit` at a time.
 */
export const WorkspaceRunsQuery = z.strictObject({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  roomId: RoomId.optional(),
  agentId: AgentId.optional(),
  status: RunStatus.optional(),
  before: RunsCursor.optional(),
  /** #311: the runs whose reply the gate held or redid before releasing it, or those the Output Checker flagged. */
  decision: z.enum(["held_or_redone", "flagged"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type WorkspaceRunsQuery = z.infer<typeof WorkspaceRunsQuery>;

/** Why the gate redid a run's reply, or held it (#308, ADR-0060). */
const GateReason = z.enum(["permissions_changed", "citation_outside_room"]);

/** #311: the Output Checker's verdict on a run's posted reply (ADR-0057): only it observes, it never holds (P3). */
const CheckerVerdict = z.enum(["passed", "flagged", "failed"]);

/** A run of the Owner's Runs (#22), in the list and in its detail. */
const WorkspaceRunDto = z.strictObject({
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
  /** #1157: why its model could not be reached; `null` for any other end, and for the runs failed before #1157. */
  modelFailureReason: ModelFailureReason.nullable(),
  createdAt: z.iso.datetime(),
  /** #311: when it left the agent's queue and began to work; `null` while it waits there. */
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  /** From when it was asked for to its end, its wait in the agent's queue included. */
  durationMs: z.number().int().min(0).nullable(),
  activeMs: z.number().int().min(0),
  steps: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  costMicroUsd: z.number().int().min(0),
  /** #233: the run this one repeats, launched by "Try again"; and the run "Try again" launched for this one. */
  retryOf: RunId.nullable(),
  retriedBy: RunId.nullable(),
  /**
   * #311: what the gate decided about the reply: released at once, released after `redoCount` redos (`redone`), or
   * held after them, nothing posted; `null` while the run works, or when it ended before the gate decided.
   */
  gate: z
    .strictObject({ decision: z.enum(["released", "redone", "held"]), redoCount: z.number().int().min(0) })
    .nullable(),
  /** #311: the checker's verdict; `null` before it answers, and when the run posted nothing for it to read. */
  checker: CheckerVerdict.nullable(),
  /** #626: `awaiting_approval` for who asked to connect their own account to a Tool, not for a decision on a write. */
  waitingForAccount: z.boolean(),
});

/**
 * Response of `GET /runs`, only for Owners (#22): the workspace's runs, newest first, each with who asked, its agent's
 * version and model, how it ended and what it spent; never anything of the conversation. The cost is an estimate,
 * the tokens priced by the model's table, in whole millionths of a dollar (ADR-0036). `total` is of every run that
 * passes the filter, not of the page; `next` is where the next page starts, or `null` on the last one.
 */
export const WorkspaceRunsResponse = z.strictObject({
  runs: z.array(WorkspaceRunDto),
  next: RunsCursor.nullable(),
  total: z.strictObject({ count: z.number().int().min(0), costMicroUsd: z.number().int().min(0) }),
});
export type WorkspaceRunsResponse = z.infer<typeof WorkspaceRunsResponse>;

/** #311: the run of `GET /runs/:runId`. */
export const WorkspaceRunParam = z.strictObject({ runId: RunId });

/**
 * #311: response of `GET /runs/:runId`, only for Owners (epic #3, P11): the run as the list shows it, every decision of
 * the gate in the order it was taken, with its reason and time, and the checker's verdict, with its score from 0 to 1
 * or why it gave none (`failure`). Never the text of the request or of the reply (ADR-0014).
 */
export const WorkspaceRunResponse = z.strictObject({
  run: WorkspaceRunDto,
  gate: z.array(
    z.strictObject({
      decision: z.enum(["redone", "released", "held"]),
      /** Why the reply was redone or held; a release has none. */
      reason: GateReason.nullable(),
      at: z.iso.datetime(),
    }),
  ),
  checker: z
    .strictObject({
      verdict: CheckerVerdict,
      score: z.number().min(0).max(1).nullable(),
      failure: z.enum(["timeout", "error"]).nullable(),
      at: z.iso.datetime(),
    })
    .nullable(),
});
export type WorkspaceRunResponse = z.infer<typeof WorkspaceRunResponse>;

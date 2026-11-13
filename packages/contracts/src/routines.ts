import { z } from "zod";
import { AgentId, EventId, RoomId, RoutineFiringId, RoutineId, RunId, toPublicId, UserId } from "./ids.ts";

// Launch pack (ADR-0117): a Routine sends an agent a request in a Room on a schedule or when a webhook is called. The
// request is a message of whoever created the Routine, marked with the Routine, so the run goes through the same gates,
// approvals and budgets as a person's mention.

/** The Run Worker's workflow a Routine's schedule starts at each firing; it carries ids only. */
export const ROUTINE_FIRE_WORKFLOW = "routineFireWorkflow";

/** The id of a Routine's Temporal Schedule. */
export const routineScheduleId = (routineId: string): string => `schedule_${toPublicId("routine", routineId)}`;

/** The id of the workflow each firing of the schedule starts; Temporal appends the scheduled time to it. */
export const routineFireWorkflowId = (routineId: string): string => `fire_${toPublicId("routine", routineId)}`;

/** What the workflow of a firing carries: the Routine and its workspace, nothing else. */
export type RoutineFireRequest = { routineId: string; workspaceId: string };

/** After this many failed firings in a row, a Routine pauses itself. */
export const ROUTINE_MAX_CONSECUTIVE_FAILURES = 3;

// One cron field: `*`, a number, a range or a three-letter name, each with an optional step, joined by commas.
const CRON_FIELD =
  /^(\*|[0-9]+(-[0-9]+)?|[A-Za-z]{3}(-[A-Za-z]{3})?)(\/[0-9]+)?(,(\*|[0-9]+(-[0-9]+)?|[A-Za-z]{3}(-[A-Za-z]{3})?)(\/[0-9]+)?)*$/;

/** Five fields: minute, hour, day of month, month, day of week. */
export const CronExpression = z
  .string()
  .trim()
  .refine((value) => {
    const fields = value.split(/\s+/);
    return fields.length === 5 && fields.every((field) => CRON_FIELD.test(field));
  }, "Expected a cron expression of five fields: minute, hour, day of month, month, day of week");

/** An IANA time zone, as `America/Sao_Paulo` or `UTC`. */
export const TimeZone = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Expected an IANA time zone, as America/Sao_Paulo");

const ScheduleTrigger = z.strictObject({ type: z.literal("schedule"), cron: CronExpression, timezone: TimeZone });
const WebhookTrigger = z.strictObject({ type: z.literal("webhook") });
export const RoutineTrigger = z.discriminatedUnion("type", [ScheduleTrigger, WebhookTrigger]);
export type RoutineTrigger = z.infer<typeof RoutineTrigger>;

const RoutineName = z.string().trim().min(1).max(80);
const RoutineInstructions = z.string().trim().min(1).max(4_000);

export const CreateRoutineBody = z.strictObject({
  name: RoutineName,
  agentId: AgentId,
  roomId: RoomId,
  instructions: RoutineInstructions,
  trigger: RoutineTrigger,
});
export type CreateRoutineBody = z.infer<typeof CreateRoutineBody>;

/** What an edit may change; the trigger's type stays the one the Routine was created with. */
export const UpdateRoutineBody = z.strictObject({
  name: RoutineName.optional(),
  instructions: RoutineInstructions.optional(),
  schedule: z.strictObject({ cron: CronExpression, timezone: TimeZone }).optional(),
});
export type UpdateRoutineBody = z.infer<typeof UpdateRoutineBody>;

export const RoutineParam = z.strictObject({ routineId: RoutineId });
export const RoutineListQuery = z.strictObject({ agentId: AgentId.optional() });
export const WebhookParam = z.strictObject({ token: z.string().min(20).max(200) });

/** "Run now": `eventId` from the client, so a retry fires once. */
export const RunRoutineBody = z.strictObject({ eventId: EventId });

export const RoutineFiringTrigger = z.enum(["schedule", "webhook", "manual"]);

/**
 * `requested`: the message is in the Room and the agent's run was asked for. `refused`: nothing was sent, as when the
 * creator lost access to the Room or the agent left it; `reason` says why.
 */
export const RoutineFiringStatus = z.enum(["requested", "refused"]);

const RunStatus = z.enum(["queued", "working", "awaiting_approval", "done", "limit_reached", "failed", "cancelled"]);

export const RoutineFiringResponse = z.strictObject({
  id: RoutineFiringId,
  trigger: RoutineFiringTrigger,
  status: RoutineFiringStatus,
  reason: z.string().nullable(),
  firedAt: z.iso.datetime(),
  /** The seq of the message in the Room, when one was sent. */
  roomSeq: z.number().int().positive().nullable(),
  run: z.strictObject({ id: RunId, status: RunStatus }).nullable(),
});
export type RoutineFiringResponse = z.infer<typeof RoutineFiringResponse>;

export const RoutineFiringListResponse = z.strictObject({ firings: z.array(RoutineFiringResponse) });
export type RoutineFiringListResponse = z.infer<typeof RoutineFiringListResponse>;

export const RoutineResponse = z.strictObject({
  id: RoutineId,
  name: z.string(),
  instructions: z.string(),
  agent: z.strictObject({ id: AgentId, name: z.string() }),
  room: z.strictObject({ id: RoomId, name: z.string() }),
  trigger: RoutineTrigger,
  /** `paused` by a person (`manual`) or by itself after failing in a row (`failing`). */
  status: z.enum(["active", "paused"]),
  pausedReason: z.enum(["manual", "failing"]).nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  /** The next scheduled firing; null for a webhook or a paused Routine, or when the scheduler did not answer. */
  nextRunAt: z.iso.datetime().nullable(),
  lastFiring: RoutineFiringResponse.nullable(),
  createdBy: z.strictObject({ id: UserId, name: z.string() }),
  createdAt: z.iso.datetime(),
  /** Whether the caller, its creator, may edit it, run it now and get a new webhook token. */
  canEdit: z.boolean(),
});
export type RoutineResponse = z.infer<typeof RoutineResponse>;

export const RoutineListResponse = z.strictObject({ routines: z.array(RoutineResponse) });
export type RoutineListResponse = z.infer<typeof RoutineListResponse>;

/**
 * A new Routine; one triggered by a webhook carries its secret path once, here and on a new token, and never again:
 * only its hash is stored.
 */
export const CreatedRoutineResponse = z.strictObject({
  routine: RoutineResponse,
  webhookPath: z.string().nullable(),
});
export type CreatedRoutineResponse = z.infer<typeof CreatedRoutineResponse>;

export const WebhookTokenResponse = z.strictObject({ webhookPath: z.string() });
export type WebhookTokenResponse = z.infer<typeof WebhookTokenResponse>;

/** The answer to a webhook call: `duplicate` when its `Idempotency-Key` fired already. */
export const WebhookAcceptedResponse = z.strictObject({ accepted: z.literal(true), duplicate: z.boolean() });
export type WebhookAcceptedResponse = z.infer<typeof WebhookAcceptedResponse>;

/** The API's path of a Routine's webhook, under the API's own prefix. */
export const routineWebhookPath = (token: string): string => `/hooks/routines/${token}`;

/** The mark a Routine's request carries in the Room's log. */
export const RoutineMark = z.strictObject({ id: RoutineId, name: z.string() });

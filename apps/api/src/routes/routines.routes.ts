import {
  type CreatedRoutineResponse,
  CreateRoutineBody,
  fromPublicId,
  type RoutineFiringListResponse,
  type RoutineFiringResponse,
  RoutineListQuery,
  type RoutineListResponse,
  RoutineParam,
  type RoutineResponse,
  RunRoutineBody,
  routineWebhookPath,
  toPublicId,
  UpdateRoutineBody,
  type WebhookAcceptedResponse,
  WebhookParam,
  type WebhookTokenResponse,
} from "@agora/contracts";
import {
  callRoutineWebhook,
  createRoutine,
  type Deps,
  deleteRoutine,
  editRoutine,
  type FiringView,
  listRoutineFirings,
  listRoutines,
  pauseRoutine,
  type RoutineView,
  replaceWebhookToken,
  resumeRoutine,
  runRoutineNow,
} from "@agora/domain";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

// ADR-0117: the Routines of the workspace, and the receiver of their webhooks.

const toFiringDto = (firing: FiringView): RoutineFiringResponse => ({
  id: toPublicId("routineFiring", firing.id),
  trigger: firing.trigger,
  status: firing.status,
  reason: firing.reason,
  firedAt: firing.createdAt.toISOString(),
  roomSeq: firing.roomSeq,
  run: firing.run && { id: toPublicId("run", firing.run.id), status: firing.run.status },
});

const toRoutineDto = (routine: RoutineView): RoutineResponse => ({
  id: toPublicId("routine", routine.id),
  name: routine.name,
  instructions: routine.instructions,
  agent: { id: toPublicId("agent", routine.agentId), name: routine.agentName },
  room: { id: toPublicId("room", routine.roomId), name: routine.roomName },
  trigger: routine.trigger,
  status: routine.status,
  pausedReason: routine.pausedReason,
  consecutiveFailures: routine.consecutiveFailures,
  nextRunAt: routine.nextRunAt?.toISOString() ?? null,
  lastFiring: routine.lastFiring && toFiringDto(routine.lastFiring),
  createdBy: { id: toPublicId("user", routine.createdBy), name: routine.createdByName },
  createdAt: routine.createdAt.toISOString(),
  canEdit: routine.canEdit,
});

type RoutineError =
  | { code: "routine_not_found" }
  | { code: "room_not_found" }
  | { code: "routine_target_unavailable" }
  | { code: "not_a_schedule" }
  | { code: "routine_paused" }
  | { code: "rate_limited"; retryAfterSeconds: number };

// A map, not a switch: the type requires every code, so none falls to a generic 500.
const ROUTINE_PROBLEMS: Record<RoutineError["code"], ProblemInput<ContentfulStatusCode>> = {
  routine_not_found: { status: 404, code: "not_found", title: "Not found" },
  room_not_found: { status: 404, code: "not_found", title: "Not found" },
  routine_target_unavailable: {
    status: 422,
    code: "routine_target_unavailable",
    title: "The agent cannot be asked in this Room",
    detail: "agentId: Choose an agent of the Room that you can mention there.",
  },
  not_a_schedule: {
    status: 400,
    code: "validation_failed",
    title: "Invalid request",
    detail: "schedule: A Routine triggered by a webhook has no schedule.",
  },
  routine_paused: { status: 409, code: "routine_paused", title: "The Routine is paused" },
  rate_limited: { status: 429, code: "rate_limited", title: "Too many calls", detail: "Try again in a minute." },
};

const routineProblem = (c: Context, error: RoutineError) => {
  if (error.code === "rate_limited") c.header("retry-after", String(error.retryAfterSeconds));
  return problem(c, ROUTINE_PROBLEMS[error.code]);
};

// The schemas already checked the prefixes, so the conversion always answers; the fallback only satisfies the type.
const routineIdOf = (param: { routineId: string }) => fromPublicId("routine", param.routineId) ?? param.routineId;
const agentIdOf = (id: string) => fromPublicId("agent", id) ?? id;
const roomIdOf = (id: string) => fromPublicId("room", id) ?? id;

// Stryker disable next-line StringLiteral: Hono joins the mount path with "/" and "" into one route.
const ROOT = "/";

/** ADR-0117: Routines → list, create, edit, pause, resume, run now, delete, a new webhook token, firings. */
export const routineRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get(ROOT, validate("query", RoutineListQuery), async (c) => {
      const { agentId } = c.req.valid("query");
      const routines = await listRoutines(deps, c.get("auth"), {
        agentId: agentId === undefined ? undefined : agentIdOf(agentId),
      });
      const body: RoutineListResponse = { routines: routines.map(toRoutineDto) };
      return c.json(body, 200);
    })
    .post(ROOT, validate("json", CreateRoutineBody), async (c) => {
      const input = c.req.valid("json");
      const result = await createRoutine(deps, c.get("auth"), {
        ...input,
        agentId: agentIdOf(input.agentId),
        roomId: roomIdOf(input.roomId),
      });
      if (!result.ok) return routineProblem(c, result.error);
      const { routine, webhookToken } = result.value;
      const body: CreatedRoutineResponse = {
        routine: toRoutineDto(routine),
        webhookPath: webhookToken === null ? null : routineWebhookPath(webhookToken),
      };
      return c.json(body, 201);
    })
    .patch("/:routineId", validate("param", RoutineParam), validate("json", UpdateRoutineBody), async (c) => {
      const result = await editRoutine(deps, c.get("auth"), routineIdOf(c.req.valid("param")), c.req.valid("json"));
      if (!result.ok) return routineProblem(c, result.error);
      return c.json(toRoutineDto(result.value), 200);
    })
    .delete("/:routineId", validate("param", RoutineParam), async (c) => {
      const result = await deleteRoutine(deps, c.get("auth"), routineIdOf(c.req.valid("param")));
      if (!result.ok) return routineProblem(c, result.error);
      return c.body(null, 204);
    })
    .post("/:routineId/pause", validate("param", RoutineParam), async (c) => {
      const result = await pauseRoutine(deps, c.get("auth"), routineIdOf(c.req.valid("param")));
      if (!result.ok) return routineProblem(c, result.error);
      return c.json(toRoutineDto(result.value), 200);
    })
    .post("/:routineId/resume", validate("param", RoutineParam), async (c) => {
      const result = await resumeRoutine(deps, c.get("auth"), routineIdOf(c.req.valid("param")));
      if (!result.ok) return routineProblem(c, result.error);
      return c.json(toRoutineDto(result.value), 200);
    })
    .post("/:routineId/run", validate("param", RoutineParam), validate("json", RunRoutineBody), async (c) => {
      const result = await runRoutineNow(deps, c.get("auth"), {
        routineId: routineIdOf(c.req.valid("param")),
        eventId: c.req.valid("json").eventId,
      });
      if (!result.ok) return routineProblem(c, result.error);
      return c.json(toFiringDto({ ...result.value.firing, run: null }), result.value.duplicate ? 200 : 201);
    })
    .post("/:routineId/webhook-token", validate("param", RoutineParam), async (c) => {
      const result = await replaceWebhookToken(deps, c.get("auth"), routineIdOf(c.req.valid("param")));
      if (!result.ok) return routineProblem(c, result.error);
      const body: WebhookTokenResponse = { webhookPath: routineWebhookPath(result.value.webhookToken) };
      return c.json(body, 200);
    })
    .get("/:routineId/firings", validate("param", RoutineParam), async (c) => {
      const result = await listRoutineFirings(deps, c.get("auth"), routineIdOf(c.req.valid("param")));
      if (!result.ok) return routineProblem(c, result.error);
      const body: RoutineFiringListResponse = { firings: result.value.map(toFiringDto) };
      return c.json(body, 200);
    });

/** The largest body a webhook may send; the request carries at most its first 8 000 characters. */
const WEBHOOK_MAX_BYTES = 64 * 1024;

/**
 * ADR-0117: the receiver of the Routines' webhooks. No session: the secret token in the path says which Routine, and
 * an unknown token is a 404 as any other path. `Idempotency-Key` fires once per key. The body is never logged.
 */
export const routineHookRoutes = (deps: Deps) =>
  factory.createApp().post(
    "/:token",
    validate("param", WebhookParam),
    bodyLimit({
      maxSize: WEBHOOK_MAX_BYTES,
      onError: (c) => problem(c, { status: 413, code: "payload_too_large", title: "The body is too large" }),
    }),
    async (c) => {
      const idempotencyKey = c.req.header("idempotency-key")?.slice(0, 200);
      const result = await callRoutineWebhook(deps, {
        token: c.req.valid("param").token,
        idempotencyKey,
        payload: await c.req.text(),
      });
      if (!result.ok) return routineProblem(c, result.error);
      const body: WebhookAcceptedResponse = { accepted: true, duplicate: result.value.duplicate };
      return c.json(body, 202);
    },
  );

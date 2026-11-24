import { RewriteDraftBody, type RewriteDraftResponse, RoomParam } from "@agora/contracts";
import { type Deps, rewriteDraftWithCredits } from "@agora/domain";
import { recordDraftRewrite } from "@agora/telemetry";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

type RewriteErrorCode = Extract<Awaited<ReturnType<typeof rewriteDraftWithCredits>>, { ok: false }>["error"]["code"];

/**
 * The largest body a draft of 20,000 characters makes: 4 bytes in UTF-8 each, or 6 escaped in JSON, with room for the
 * style. A body past it is refused before it is read whole.
 */
const MAX_BODY_BYTES = 128 * 1024;

const TOO_LARGE = {
  status: 413,
  code: "payload_too_large",
  title: "The draft is too large",
  detail: "text: Shorten the message to rewrite it.",
} as const;

/** What each refusal of a rewrite answers; the type keeps it whole. */
const REWRITE_PROBLEMS: Record<RewriteErrorCode, ProblemInput<ContentfulStatusCode>> = {
  room_not_found: NOT_FOUND,
  not_a_member: { status: 403, code: "forbidden", title: "Forbidden", detail: "Join the Room to write in it." },
  room_archived: ROOM_ARCHIVED,
  rate_limited: {
    status: 429,
    code: "rate_limited",
    title: "Too many rewrites",
    detail: "Wait a minute before asking for another rewrite.",
  },
  draft_rewrite_unavailable: {
    status: 503,
    code: "draft_rewrite_unavailable",
    title: "Rewrite unavailable",
    detail: "The draft could not be rewritten now. Try again in a moment.",
  },
  out_of_credits: {
    status: 402,
    code: "out_of_credits",
    title: "Out of credits",
    detail: "This workspace is out of credits. Add credits to rewrite with AI again.",
  },
};

/**
 * #709 (d), ADR-0084: the composer's "Write with AI": a draft rewritten by the workspace's model, for the person to take
 * or leave; nothing is sent. Mounted only by `roomRoutes` under `/:roomId`, behind its session and workspace check.
 */
export const roomDraftRewriteRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>().post(
    "/draft-rewrites",
    validate("param", RoomParam),
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => problem(c, TOO_LARGE) }),
    validate("json", RewriteDraftBody),
    async (c) => {
      const result = await rewriteDraftWithCredits({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // The schema checked the prefix: what follows it is the bare id (ADR-0013).
        roomId: c.req.valid("param").roomId.slice("room_".length),
        ...c.req.valid("json"),
      });
      // The count of the rewrites asked, by outcome only: never the draft (ADR-0014).
      recordDraftRewrite(result.ok ? "rewritten" : result.error.code);
      if (!result.ok) {
        if (result.error.code === "rate_limited") c.header("retry-after", String(result.error.retryAfterSeconds));
        return problem(c, REWRITE_PROBLEMS[result.error.code]);
      }
      const body: RewriteDraftResponse = { text: result.value.text };
      return c.json(body, 200);
    },
  );

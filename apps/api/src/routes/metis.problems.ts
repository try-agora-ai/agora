import type { assistAgent } from "@agora/domain";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type ProblemInput, problem } from "../http/problem.ts";

// #761, #764, ADR-0083: what the Metis tabs of the agent's and the Skill's editors answer alike.

/**
 * The largest body a draft and a conversation at their limits make, escaped in JSON; a body past it is refused before
 * it is read whole.
 */
export const metisBodyLimit = bodyLimit({
  maxSize: 6 * 1024 * 1024,
  onError: (c) =>
    problem(c, {
      status: 413,
      code: "payload_too_large",
      title: "The conversation is too large",
      detail: "messages: Close the editor to start again.",
    }),
});

type MetisError = Extract<Awaited<ReturnType<typeof assistAgent>>, { ok: false }>["error"];

/** What each refusal of Metis answers; the type keeps it whole. */
const METIS_PROBLEMS: Record<MetisError["code"], ProblemInput<ContentfulStatusCode>> = {
  not_found: { status: 404, code: "not_found", title: "Not found" },
  rate_limited: {
    status: 429,
    code: "rate_limited",
    title: "Too many questions to Metis",
    detail: "Wait a minute before asking Metis again.",
  },
  agent_assist_unavailable: {
    status: 503,
    code: "agent_assist_unavailable",
    title: "Metis is unavailable",
    detail: "Metis could not answer now. Try again in a moment.",
  },
  out_of_credits: {
    status: 402,
    code: "out_of_credits",
    title: "Out of credits",
    detail: "This workspace is out of credits. Add credits to use Metis again.",
  },
};

/** The refusal of an ask to Metis; past the limit, with when to ask again (review N1: 10 asks a minute a person). */
export function metisProblem(c: Context, error: MetisError) {
  if (error.code === "rate_limited") c.header("retry-after", String(error.retryAfterSeconds));
  return problem(c, METIS_PROBLEMS[error.code]);
}

import type { Problem, ProblemCode } from "@agora/contracts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "./factory.ts";

export type ProblemInput<S extends ContentfulStatusCode> = {
  status: S;
  code: ProblemCode;
  title: string;
  detail?: string;
};

/** The only way to answer an error: RFC 9457, with a `code` from the closed list in `@agora/contracts`. */
export function problem<S extends ContentfulStatusCode, E extends AppEnv>(c: Context<E>, input: ProblemInput<S>) {
  const body: Problem = {
    type: "about:blank",
    title: input.title,
    status: input.status,
    code: input.code,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    requestId: c.get("requestId"),
  };
  return c.json(body, input.status, { "content-type": "application/problem+json" });
}

export function clientErrorProblem(status: ContentfulStatusCode): ProblemInput<ContentfulStatusCode> {
  switch (status) {
    case 400:
      return { status, code: "validation_failed", title: "Invalid request" };
    case 401:
      return { status, code: "unauthorized", title: "Unauthorized" };
    case 404:
      return { status, code: "not_found", title: "Not found" };
    case 413:
      return { status, code: "payload_too_large", title: "Payload too large" };
    default:
      return { status, code: "bad_request", title: "Bad request" };
  }
}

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
export function problem<S extends ContentfulStatusCode>(c: Context<AppEnv>, input: ProblemInput<S>) {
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

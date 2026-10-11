import { zValidator } from "@hono/zod-validator";
import type { Context, ValidationTargets } from "hono";
import type { z } from "zod";
import type { AppEnv } from "./factory.ts";
import { problem } from "./problem.ts";

type Outcome = {
  success: boolean;
  target: string;
  error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> };
};

function rejectInvalid(result: Outcome, c: Context<AppEnv>) {
  if (result.success || !result.error) return;
  const detail = result.error.issues
    .map((issue) => `${issue.path.map(String).join(".") || result.target}: ${issue.message}`)
    .join("; ");
  return problem(c, { status: 400, code: "validation_failed", title: "Invalid request", detail });
}

/** Validates the input with a schema from `@agora/contracts`; outside the format, answers 400. */
export const validate = <Target extends keyof ValidationTargets, Schema extends z.ZodType>(
  target: Target,
  schema: Schema,
) => zValidator<Schema, Target, AppEnv, string, typeof rejectInvalid>(target, schema, rejectInvalid);

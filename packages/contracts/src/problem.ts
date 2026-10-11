import { z } from "zod";

/** Lista fechada de códigos de erro da API. A web decide pelo `code`, nunca pelo texto. */
export const ProblemCode = z.enum(["validation_failed", "not_found", "internal_error"]);
export type ProblemCode = z.infer<typeof ProblemCode>;

/** Corpo de erro da API, no formato da RFC 9457 (`application/problem+json`). */
export const Problem = z.strictObject({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: ProblemCode,
  detail: z.string().optional(),
  requestId: z.string().optional(),
});
export type Problem = z.infer<typeof Problem>;

import { expect } from "vitest";
import type { z } from "zod";

/** Checks the status and validates the body against the `@agora/contracts` schema. */
export async function expectJson<S extends z.ZodType>(res: Response, status: number, schema: S): Promise<z.infer<S>> {
  expect(res.status).toBe(status);
  return schema.parse(await res.json());
}

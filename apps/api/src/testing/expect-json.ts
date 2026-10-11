import { expect } from "vitest";
import type { z } from "zod";

/** Confere o status e valida o corpo contra o schema de `@agora/contracts`. */
export async function expectJson<S extends z.ZodType>(res: Response, status: number, schema: S): Promise<z.infer<S>> {
  expect(res.status).toBe(status);
  return schema.parse(await res.json());
}

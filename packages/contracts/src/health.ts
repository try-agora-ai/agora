import { z } from "zod";

export const DependencyStatus = z.enum(["up", "down"]);
export type DependencyStatus = z.infer<typeof DependencyStatus>;

/** Resposta de `GET /health`: 200 com tudo no ar, 503 com ao menos uma dependência fora. */
export const HealthResponse = z.strictObject({
  status: z.enum(["ok", "unavailable"]),
  dependencies: z.strictObject({
    postgres: DependencyStatus,
    redis: DependencyStatus,
  }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

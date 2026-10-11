import { z } from "zod";

const DependencyStatus = z.enum(["up", "down"]);

/** Response of `GET /health`: 200 with everything up, 503 with at least one dependency down. */
export const HealthResponse = z.strictObject({
  status: z.enum(["ok", "unavailable"]),
  dependencies: z.strictObject({
    postgres: DependencyStatus,
    redis: DependencyStatus,
  }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

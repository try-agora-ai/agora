import type { HealthResponse } from "@agora/contracts";
import { checkHealth, type Deps, type HealthReport } from "@agora/domain";
import { factory } from "../http/factory.ts";

const toHealthDto = (report: HealthReport): HealthResponse => ({
  status: report.healthy ? "ok" : "unavailable",
  dependencies: { postgres: report.postgres, redis: report.redis },
});

export const healthRoutes = (deps: Deps) =>
  factory.createApp().get("/", async (c) => {
    const report = await checkHealth({ ...deps, logger: c.get("logger") });
    return c.json(toHealthDto(report), report.healthy ? 200 : 503);
  });

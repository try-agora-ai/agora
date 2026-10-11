import { sql } from "drizzle-orm";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";

export type DependencyState = "up" | "down";

export type HealthReport = {
  healthy: boolean;
  postgres: DependencyState;
  redis: DependencyState;
};

export type CheckHealthInput = {
  /** Quanto esperar por cada dependência antes de considerá-la fora. */
  timeoutMs?: number;
};

/** Pergunta ao Postgres e ao Redis se estão no ar. Não lê dado de workspace nenhum. */
export async function checkHealth(
  deps: Pick<Deps, "db" | "redis" | "logger">,
  input: CheckHealthInput = {},
): Promise<HealthReport> {
  const timeoutMs = input.timeoutMs ?? 2_000;
  const probe = async (name: string, ping: () => Promise<unknown>): Promise<DependencyState> => {
    try {
      await withTimeout(ping(), timeoutMs, name);
      return "up";
    } catch (error) {
      deps.logger.error("health check failed", { dependency: name, ...errorFields(error) });
      return "down";
    }
  };

  const [postgres, redis] = await Promise.all([
    probe("postgres", () => deps.db.execute(sql`select 1`)),
    probe("redis", () => deps.redis.ping()),
  ]);
  return { healthy: postgres === "up" && redis === "up", postgres, redis };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, name: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} did not answer within ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

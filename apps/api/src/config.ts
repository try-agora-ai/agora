import { z } from "zod";

// The only API file that reads environment variables. All configuration arrives through them.
const DatabaseEnv = z.object({
  /** URL of the API database. Each service has its own database and its own variable. */
  API_DATABASE_URL: z.string().min(1),
});

const ApiEnv = DatabaseEnv.extend({
  REDIS_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  LOG_ERROR_STACK_FULL: z.enum(["true", "false"]).default("false"),
}).refine((env) => env.LOG_ERROR_STACK_FULL !== "true" || env.NODE_ENV === "development", {
  path: ["LOG_ERROR_STACK_FULL"],
  message: "Full error stacks require NODE_ENV=development",
});

const MigrateEnv = DatabaseEnv.extend({
  /** Only the container image sets it: there the migrations do not sit next to the source code. */
  MIGRATIONS_DIR: z.string().min(1).optional(),
});

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function parseEnv<S extends z.ZodType>(schema: S, env: Env): z.infer<S> {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = schema.safeParse(present);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    return name in present ? `${name} is invalid (${issue.message})` : `${name} is required`;
  });
  throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
}

export function loadConfig(env: Env = process.env) {
  const parsed = parseEnv(ApiEnv, env);
  return {
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl: parsed.API_DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    fullErrorStack: parsed.LOG_ERROR_STACK_FULL === "true",
  };
}

/** The migrations command only needs to know where the database is. */
export function loadMigrateConfig(env: Env = process.env) {
  const parsed = parseEnv(MigrateEnv, env);
  return { databaseUrl: parsed.API_DATABASE_URL, migrationsDir: parsed.MIGRATIONS_DIR };
}

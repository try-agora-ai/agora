import { z } from "zod";

// Único arquivo da API que lê variáveis de ambiente. Toda a configuração chega por elas.
const DatabaseEnv = z.object({
  /** Endereço do banco da API. Cada serviço tem o seu banco e a sua variável. */
  API_DATABASE_URL: z.string().min(1),
});

const ApiEnv = DatabaseEnv.extend({
  REDIS_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const MigrateEnv = DatabaseEnv.extend({
  /** Só a imagem de contêiner define: lá as migrations não ficam ao lado do código-fonte. */
  MIGRATIONS_DIR: z.string().min(1).optional(),
});

export type Env = Record<string, string | undefined>;
export type ApiConfig = ReturnType<typeof loadConfig>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function parseEnv<S extends z.ZodType>(schema: S, env: Env): z.infer<S> {
  // Variável definida como vazia conta como ausente.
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
  };
}

/** O comando de migrations só precisa saber onde está o banco. */
export function loadMigrateConfig(env: Env = process.env) {
  const parsed = parseEnv(MigrateEnv, env);
  return { databaseUrl: parsed.API_DATABASE_URL, migrationsDir: parsed.MIGRATIONS_DIR };
}

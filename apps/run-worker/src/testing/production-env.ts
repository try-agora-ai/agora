/**
 * #1436: the environment the worker's start checks ask of a production worker (config.ts) beyond its connections, with
 * `env` on top. A test that starts the worker as its image does, where NODE_ENV defaults to production, takes it from
 * here, so a new required variable is added once instead of turning every such test red, as SIGN_UP did (ADR-0173).
 */
export function productionWorkerEnv(env: Record<string, string>): Record<string, string> {
  return { NODE_ENV: "production", SIGN_UP: "invite", ...env };
}

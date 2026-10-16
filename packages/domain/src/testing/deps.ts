import { createBetterAuthIdentity } from "../adapters/better-auth/better-auth-identity.ts";
import { createDevIdentity } from "../adapters/better-auth/dev-identity.ts";
import type { Deps } from "../deps.ts";
import type { Clock } from "../platform/clock.ts";
import { closeDb, createDb } from "../platform/db/create-db.ts";
import type { Logger } from "../platform/logger.ts";
import { createRedis } from "../platform/redis.ts";
import type { IdentityProvider } from "../ports/identity-provider.ts";
import { FakeOAuthProviders } from "./fakes/oauth-providers.ts";
import { type MemoryLogger, memoryLogger } from "./logger.ts";
import { testWorker } from "./worker.ts";

type TestDeps = Deps & { logger: MemoryLogger; oauth: FakeOAuthProviders };

const closers: Array<() => Promise<void>> = [];

/** Closes what the tests opened; the integration setup runs it after each test. */
export async function closeTestResources(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

const testIdentityOptions = (deps: Pick<Deps, "db" | "redis" | "clock">, logger: Logger, baseUrl: string) => ({
  ...deps,
  logger,
  secret: "test-secret-of-at-least-32-characters-long",
  baseUrl,
  google: { clientId: "test-client-id", clientSecret: "test-client-secret" },
  microsoft: { clientId: "test-client-id", clientSecret: "test-client-secret" },
});

/** The login routes as the test web sees them; `baseUrl` with https gives the cookies of production. */
export function testIdentity(
  deps: Pick<Deps, "db" | "redis" | "clock">,
  logger: Logger,
  baseUrl = "http://web.test/api/auth",
): IdentityProvider {
  return createBetterAuthIdentity(testIdentityOptions(deps, logger, baseUrl));
}

/**
 * Real dependencies pointing at this worker's Postgres and Redis. Google and Microsoft are faked at the
 * network edge (`oauth`) while the test runs. `directSignIn` gives the identity of `DEV_SIGN_IN=true`.
 */
export function makeTestDeps(overrides: Partial<Deps> = {}, { directSignIn = false } = {}): TestDeps {
  const worker = testWorker();
  const redis = overrides.redis ?? createRedis({ url: worker.redisUrl, keyPrefix: worker.redisPrefix });
  if (!overrides.redis) closers.push(() => redis.close());
  const oauth = new FakeOAuthProviders();
  oauth.install();
  closers.push(async () => oauth.restore());
  const logger = memoryLogger();
  const base = { db: worker.db, clock: fixedClock("2026-01-01T00:00:00.000Z"), ...overrides, redis };
  const identity = directSignIn
    ? createDevIdentity(testIdentityOptions(base, logger, "http://web.test/api/auth"))
    : testIdentity(base, logger);
  return { identity, ...base, logger, oauth };
}

// Port 1 on localhost: nobody listens, the connection is refused right away.
const NOWHERE = "127.0.0.1:1";

/** A Postgres that is not up, to test the dependency being down. */
export function unreachableDb(): Deps["db"] {
  const db = createDb({ url: `postgres://agora:agora@${NOWHERE}/agora_test_nowhere`, connectionTimeoutMs: 500 });
  closers.push(() => closeDb(db));
  return db;
}

/** A Redis that is not up, to test the dependency being down. */
export function unreachableRedis(): Deps["redis"] {
  const redis = createRedis({ url: `redis://${NOWHERE}` });
  closers.push(() => redis.close());
  return redis;
}

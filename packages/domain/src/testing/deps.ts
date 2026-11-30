import { createBetterAuthIdentity } from "../adapters/better-auth/better-auth-identity.ts";
import { createDevIdentity } from "../adapters/better-auth/dev-identity.ts";
import type { Deps } from "../deps.ts";
import type { AgentCollections, AgentCreators, AgentRooms, AgentSkills, AgentTools } from "../modules/agents/index.ts";
import type { WithAgentGroupMembers } from "../modules/identity/index.ts";
import { listCredentialOperations, withAgentLibrary } from "../modules/library/index.ts";
import type { AgentKnowledge } from "../modules/rooms/index.ts";
import { createRoomReaders } from "../modules/rooms/index.ts";
import type { Clock } from "../platform/clock.ts";
import { closeDb, createDb } from "../platform/db/create-db.ts";
import type { Logger } from "../platform/logger.ts";
import { createRedis } from "../platform/redis.ts";
import type { IdentityProvider } from "../ports/identity-provider.ts";
import type { Mailer } from "../ports/mailer.ts";
import { FakeAgentAssistant } from "./fakes/agent-assistant.ts";
import type { FakeAgentRuntime } from "./fakes/agent-runtime.ts";
import { FakeConnectionCredentials } from "./fakes/connection-credentials.ts";
import { FakeDomainRecords } from "./fakes/domain-records.ts";
import { FakeDraftRewriter } from "./fakes/draft-rewriter.ts";
import { FakeLibraryIndex } from "./fakes/library-index.ts";
import { FakeLibrarySources } from "./fakes/library-sources.ts";
import { FakeMailer } from "./fakes/mailer.ts";
import { FakeMessageAttachments } from "./fakes/message-attachments.ts";
import { FakeModelProvider } from "./fakes/model-provider.ts";
import { FakeOAuthProviders } from "./fakes/oauth-providers.ts";
import { FakeRoutineScheduler } from "./fakes/routine-scheduler.ts";
import { FakeRunLauncher } from "./fakes/run-launcher.ts";
import { FakeToolServer } from "./fakes/tool-server.ts";
import { FakeWebPush } from "./fakes/web-push.ts";
import { type MemoryLogger, memoryLogger } from "./logger.ts";
import { testWorker } from "./worker.ts";

type TestDeps = Deps & {
  logger: MemoryLogger;
  oauth: FakeOAuthProviders;
  mailer: FakeMailer;
  /** #997: the DNS, which answers only the TXT records a test scripted. */
  domainRecords: FakeDomainRecords;
  runLauncher: FakeRunLauncher;
  /** ADR-0123: Temporal's Schedules, in memory. */
  routineScheduler: FakeRoutineScheduler;
  libraryIndex: FakeLibraryIndex;
  librarySources: FakeLibrarySources;
  messageAttachments: FakeMessageAttachments;
  /** #709 (d): the Run Worker's half of a draft's rewrite, in this process; `draftModel` is its model. */
  draftRewriter: FakeDraftRewriter;
  draftModel: FakeAgentRuntime;
  /** #761: the Run Worker's half of Metis in the agent's editor, in this process; `metisModel` is its model. */
  agentAssistant: FakeAgentAssistant;
  metisModel: FakeAgentRuntime;
  connectionCredentials: FakeConnectionCredentials;
  /** #384: the Tools of the agent versions, as the API hands them to the agents' use cases. */
  agentTools: AgentTools;
  /** #644: the Skills of the agent versions, handed in the same way. */
  agentSkills: AgentSkills;
  agentCollections: AgentCollections;
  agentCreators: AgentCreators;
  agentGroupMembers: WithAgentGroupMembers["agentGroupMembers"];
  agentKnowledge: AgentKnowledge;
  agentRooms: AgentRooms;
  /** #384: the vault as the Run Worker reads a Tool's token from it: the same fake as `connectionCredentials`. */
  toolTokens: FakeConnectionCredentials;
  /** ADR-0124: the push service, which keeps every notification it accepted. */
  webPush: FakeWebPush;
};

const closers: Array<() => Promise<void>> = [];

/** Closes what the tests opened; the integration setup runs it after each test. */
export async function closeTestResources(): Promise<void> {
  // Last opened, first closed: a second makeTestDeps saved the first one's fake `fetch` as the one to bring back, so
  // closing in the order of opening left the fake installed for whatever runs next (#819).
  await Promise.all(
    closers
      .splice(0)
      .reverse()
      .map((close) => close()),
  );
}

/**
 * Ends the pool, or waits for the end a test already started (the API shutdown ends it itself). `ending` is set as
 * soon as end() is called, before the queries in flight finish, and pg gives no other way to wait for that end, so
 * the first end()'s promise is kept. Any later end() still goes to pg and rejects, as the shutdown tests expect.
 */
function endOnce(db: Deps["db"]): () => Promise<void> {
  const pool = db.$client;
  const end = pool.end.bind(pool);
  let first: Promise<void> | undefined;
  pool.end = () => {
    const ending = end();
    first ??= ending;
    return ending;
  };
  return () => first ?? closeDb(db);
}

function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

const testIdentityOptions = (
  deps: Pick<Deps, "db" | "redis" | "clock" | "mailer">,
  logger: Logger,
  baseUrl: string,
) => ({
  ...deps,
  logger,
  secret: "test-secret-of-at-least-32-characters-long",
  baseUrl,
  google: { clientId: "test-client-id", clientSecret: "test-client-secret" },
  microsoft: { clientId: "test-client-id", clientSecret: "test-client-secret" },
});

type DirectSignIn = NonNullable<IdentityProvider["directSignIn"]>;

/** One per test database pool, so a test's people share the library's instance, as a copy of `deps` does. */
const directSignIns = new WeakMap<Deps["db"], DirectSignIn>();

/**
 * #549: the library's own way to write a person and open their session, as the development sign-in does, for the
 * people a test needs: no OAuth round trip, which cost most of a test's CPU. Its warning goes to a logger of its own,
 * so the test's logger holds only what the test did.
 */
export function directSignInOf(deps: Pick<Deps, "db" | "redis" | "clock"> & { mailer: Mailer }): DirectSignIn {
  const known = directSignIns.get(deps.db);
  if (known) return known;
  const created = createDevIdentity(testIdentityOptions(deps, memoryLogger(), "http://web.test/api/auth")).directSignIn;
  directSignIns.set(deps.db, created);
  return created;
}

/** The login routes as the test web sees them; `baseUrl` with https gives the cookies of production. */
export function testIdentity(
  deps: Pick<Deps, "db" | "redis" | "clock"> & { mailer: Mailer },
  logger: Logger,
  baseUrl = "http://web.test/api/auth",
): IdentityProvider {
  return createBetterAuthIdentity(testIdentityOptions(deps, logger, baseUrl));
}

/**
 * Real dependencies pointing at this worker's Postgres and Redis. Google and Microsoft are faked at the
 * network edge (`oauth`) while the test runs, and the email provider by `mailer`. `directSignIn` gives the identity
 * of `DEV_SIGN_IN=true`.
 */
export function makeTestDeps(
  overrides: Partial<
    Omit<
      Deps,
      | "mailer"
      | "domainRecords"
      | "runLauncher"
      | "routineScheduler"
      | "libraryIndex"
      | "librarySources"
      | "messageAttachments"
      | "draftRewriter"
      | "agentAssistant"
      | "connectionCredentials"
      | "toolOperations"
      | "webPush"
    >
  > = {},
  { directSignIn = false } = {},
): TestDeps {
  const worker = testWorker();
  // A pool of the test's own, ended with it (#175): the server can still be reading for a stream the test already
  // closed, and that read, run during the next test's TRUNCATE, deadlocks with it. Ending the pool waits for the
  // queries in flight and refuses any later one, so the cleanup never meets the work of a test that ended.
  const db = overrides.db ?? createDb({ url: worker.databaseUrl });
  if (!overrides.db) closers.push(endOnce(db));
  const redis = overrides.redis ?? createRedis({ url: worker.redisUrl, keyPrefix: worker.redisPrefix });
  if (!overrides.redis) closers.push(() => redis.close());
  const oauth = new FakeOAuthProviders();
  oauth.install();
  closers.push(async () => oauth.restore());
  const logger = memoryLogger();
  const mailer = new FakeMailer();
  const libraryIndex = new FakeLibraryIndex();
  const connectionCredentials = new FakeConnectionCredentials();
  const base = withAgentLibrary({
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
    webOrigin: "http://web.test",
    // #1074: open, so the tests that create a workspace need no sign-up invite; the gate's own tests ask for `invite`.
    signUp: "open" as const,
    signUpLimits: { perIpPerDay: 5, perDay: 1000 },
    ownerOpeningWindowMs: 30 * 60_000,
    // One per makeTestDeps, as one per API process: two of them are two instances.
    roomReaders: createRoomReaders(),
    // #383: the defaults of the configuration.
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: 5 },
    libraryUpload: {
      maxBytes: 50 * 1024 * 1024,
      kinds: ["md", "txt", "pdf", "docx", "pptx", "csv"],
    } satisfies Deps["libraryUpload"],
    modelProviders: [
      new FakeModelProvider([
        { id: "test-small", name: "Test small", provider: "test" },
        { id: "test-large", name: "Test large", provider: "test" },
      ]),
    ],
    // #382: the MCP servers in memory, unless a test brings the real client and the fake server on the network.
    toolServer: new FakeToolServer(),
    // #642: no catalog unless a test brings one.
    toolCatalogClients: [],
    ...overrides,
    db,
    redis,
    mailer,
    domainRecords: new FakeDomainRecords(),
    runLauncher: new FakeRunLauncher(),
    routineScheduler: new FakeRoutineScheduler(),
    libraryIndex,
    librarySources: new FakeLibrarySources(libraryIndex),
    messageAttachments: new FakeMessageAttachments(),
    connectionCredentials,
    toolTokens: connectionCredentials,
    webPush: new FakeWebPush(),
  });
  // #642: the Run Worker's listing, called in this process with the same vault and servers the test uses.
  const toolDeps = { toolServer: base.toolServer, toolTokens: connectionCredentials };
  const draftRewriter = new FakeDraftRewriter(base.redis);
  const agentAssistant = new FakeAgentAssistant(base.redis);
  const toolOperations: Deps["toolOperations"] = {
    listWithCredential: (input) => listCredentialOperations(toolDeps, input),
    // Nothing to end: no connection of its own.
    close: async () => undefined,
  };
  const identity = directSignIn
    ? createDevIdentity(testIdentityOptions(base, logger, "http://web.test/api/auth"))
    : testIdentity(base, logger);
  return {
    identity,
    ...base,
    toolOperations,
    draftRewriter,
    draftModel: draftRewriter.model,
    agentAssistant,
    metisModel: agentAssistant.model,
    logger,
    oauth,
  };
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

import {
  catalogSource,
  createBetterAuthIdentity,
  createConnectorsLibrarySources,
  createCoreLibraryIndex,
  createDb,
  createDevIdentity,
  createDnsDomainRecords,
  createGatewayModels,
  createLiveKitCallMedia,
  createLogMailer,
  createMcpToolServer,
  createOpenAiModels,
  createRedis,
  createResendMailer,
  createRoomReaders,
  createStripePayments,
  createSubscriptionModels,
  createTemporalAgentAssistant,
  createTemporalCallSessions,
  createTemporalChatTurnLauncher,
  createTemporalDraftRewriter,
  createTemporalRoutineScheduler,
  createTemporalRunLauncher,
  createTemporalToolOperations,
  createVaultConnectionCredentials,
  createWebPush,
  type Deps,
  developmentVapidKeys,
  errorFields,
  type Logger,
  queuedMeetingGateway,
  systemClock,
  withCallExits,
} from "@agora/domain";
import { recordProfilePhoto, recordUsageEvent, traceHeaders } from "@agora/telemetry";
import type { loadConfig } from "./config.ts";
import { tracedToolServer } from "./traced-tool-server.ts";

/** The dependencies of the running API, and of the commands that act as it (the sample data). */
export function createDeps(config: ReturnType<typeof loadConfig>, logger: Logger): Deps {
  const errorOptions = { fullErrorStack: config.fullErrorStack };
  // Before any connection opens: a model the catalog does not know stops the start (#646).
  // #1225 (ADR-0141): with the LLM gateway, the catalog is what it has; OPENAI_MODELS narrows only the direct one.
  const modelProviders = [
    config.llmGateway ? createGatewayModels(config.llmGateway) : createOpenAiModels(config.openAiModels),
    ...createSubscriptionModels(config.subscriptions),
  ];
  const db = createDb({
    url: config.databaseUrl,
    onPoolError: (error) => logger.error("postgres pool error", errorFields(error, errorOptions)),
  });
  const redis = createRedis({
    url: config.redisUrl,
    onError: (error) => logger.warn("redis connection error", errorFields(error, errorOptions)),
  });
  // #134: Resend when its key is set, which production requires; otherwise the emails are logged, without address,
  // text or token, and not sent.
  const mailer = config.resend ? createResendMailer(config.resend) : createLogMailer(logger);
  const identityOptions = {
    db,
    redis,
    clock: systemClock,
    logger,
    mailer,
    // ADR-0137: what became of the provider's photo at each login.
    countProfilePhoto: recordProfilePhoto,
    ...config.auth,
  };
  // #709: the Library's files and the attachments of the Rooms' messages are both kept by the Connectors.
  const connectors = createConnectorsLibrarySources(config.connectors);
  // #1268: who leaves a Room, or is suspended in it, is taken out of its ongoing call.
  return withCallExits({
    db,
    redis,
    clock: systemClock,
    logger,
    mailer,
    // #997 (ADR-0109): the host's DNS, asked when an Owner verifies a domain.
    domainRecords: createDnsDomainRecords(),
    // #1286: one source, so the subscription's precedence holds and Manage still learns each provider's status.
    modelProviders: [catalogSource(modelProviders)],
    runLauncher: createTemporalRunLauncher(config.temporal),
    // #1328 (ADR-0117): a person's message that @mentions no agent asks the Run Worker whether one answers.
    chatTurns: createTemporalChatTurnLauncher(config.temporal),
    // ADR-0123: the Routines' schedules, as Temporal Schedules.
    routineScheduler: createTemporalRoutineScheduler(config.temporal),
    // #332: a call to the Core goes on in the trace of the request that made it.
    libraryIndex: createCoreLibraryIndex(config.core && { ...config.core, traceHeaders }),
    librarySources: connectors,
    messageAttachments: connectors,
    libraryUpload: config.libraryUpload,
    connectionCredentials: createVaultConnectionCredentials(config.credentials),
    // #382: the Tools' MCP servers, `https` on public addresses only, but for the hosts development allows.
    toolServer: tracedToolServer(createMcpToolServer({ allowedHosts: config.toolServerAllowedHosts })),
    // #642 (ADR-0077, D4): a Tool connected by OAuth is listed by the Run Worker, which may read its token.
    toolOperations: createTemporalToolOperations(config.temporal),
    // #709 (d), ADR-0084: a draft rewritten by the workspace's model, on the Run Worker.
    draftRewriter: createTemporalDraftRewriter(config.temporal),
    // #761, ADR-0083: Metis in the agent's editor, answered by the workspace's model on the Run Worker.
    agentAssistant: createTemporalAgentAssistant(config.temporal),
    toolCatalogClients: config.toolCatalogClients,
    // The login routes sit on the web's origin (BETTER_AUTH_URL), so the links in emails point there too.
    webOrigin: new URL(config.auth.baseUrl).origin,
    ownerOpeningWindowMs: config.ownerOpeningWindowMs,
    signUp: config.signUp,
    signUpLimits: config.signUpLimits,
    roomReaders: createRoomReaders(),
    // #1214 (ADR-0138): the calls inside a Room, where the call media is configured.
    ...(config.callMedia && { callMedia: createLiveKitCallMedia(config.callMedia) }),
    // #1216 (ADR-0140): the call's voice bridge, which brings the agents into those calls.
    ...(config.callBridgeToken && { callBridgeToken: config.callBridgeToken }),
    // ADR-0159 (#1350): the Connectors ask whether a workspace may index more, with the token the API sends them.
    ...(config.connectors && { connectorsToken: config.connectors.token }),
    // #1243 (ADR-0144): the meeting gateway, which takes a call's agents to an external meeting; its replicas take the
    // meetings from a queue in the API's Valkey.
    ...(config.callMedia &&
      config.meetingGatewayToken && {
        meetingGateway: queuedMeetingGateway({ redis, clock: systemClock }),
        meetingGatewayToken: config.meetingGatewayToken,
      }),
    // ADR-0150: Stripe charges for the paid plans; the credits stay in our ledger.
    ...(config.payments && { payments: createStripePayments({ ...config.payments, now: () => systemClock.now() }) }),
    // #1232: the team's address the people's feedback goes to; without it, "Send feedback" is not offered.
    ...(config.feedbackEmailTo && { feedbackEmailTo: config.feedbackEmailTo }),
    // #1217: the workflows of the calls inside a Room, told of each line and of each reply the voice bridge said.
    ...(config.callMedia && {
      calls: {
        sessions: createTemporalCallSessions(config.temporal),
        ...(config.calendarInvites && { calendarInvites: config.calendarInvites }),
      },
    }),
    agentRequestCaps: config.agentRequestCaps,
    // #1339 (ADR-0155): the counter of usage events by source, for a call's minutes the API records.
    billing: { ...config.billingEnforcement, onUsageEvent: (source) => recordUsageEvent(source, true) },
    // ADR-0124: browser notifications with the configured keys, or the derived pair in development only.
    ...(config.vapid !== undefined && {
      webPush: createWebPush(config.vapid === "development" ? developmentVapidKeys() : config.vapid),
    }),
    // The configuration turns devSignIn on only with NODE_ENV=development (#133).
    identity: config.devSignIn ? createDevIdentity(identityOptions) : createBetterAuthIdentity(identityOptions),
  });
}

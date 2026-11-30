import type { BillingEnforcement } from "./modules/billing/index.ts";
import type { SignUpMode } from "./modules/policy/index.ts";
import type { CallExits, RoomReaders } from "./modules/rooms/index.ts";
import type { Clock } from "./platform/clock.ts";
import type { Db } from "./platform/db/create-db.ts";
import type { Logger } from "./platform/logger.ts";
import type { Redis } from "./platform/redis.ts";
import type { AgentAssistant } from "./ports/agent-assistant.ts";
import type { CallMedia } from "./ports/call-media.ts";
import type { CallSessions } from "./ports/call-sessions.ts";
import type { ChatTurnLauncher } from "./ports/chat-turn-launcher.ts";
import type { CatalogClient, ConnectionCredentials } from "./ports/connection-credentials.ts";
import type { DomainRecords } from "./ports/domain-records.ts";
import type { DraftRewriter } from "./ports/draft-rewriter.ts";
import type { IdentityProvider } from "./ports/identity-provider.ts";
import type { LibraryIndex } from "./ports/library-index.ts";
import type { LibraryFileKind, LibrarySources } from "./ports/library-sources.ts";
import type { Mailer } from "./ports/mailer.ts";
import type { MeetingGateway } from "./ports/meeting-gateway.ts";
import type { MeetingNotesWriter } from "./ports/meeting-notes-writer.ts";
import type { MessageAttachments } from "./ports/message-attachments.ts";
import type { ModelProvider } from "./ports/model-provider.ts";
import type { PaymentProvider } from "./ports/payment-provider.ts";
import type { RoutineScheduler } from "./ports/routine-scheduler.ts";
import type { RunLauncher } from "./ports/run-launcher.ts";
import type { ToolOperationJudge } from "./ports/tool-operation-judge.ts";
import type { ToolOperations } from "./ports/tool-operations.ts";
import type { ToolServer } from "./ports/tool-server.ts";
import type { TurnJudge } from "./ports/turn-judge.ts";
import type { WebPush } from "./ports/web-push.ts";

/** Dependencies passed explicitly to every use case. Nothing arrives through a singleton. */
export type Deps = {
  db: Db;
  redis: Redis;
  clock: Clock;
  logger: Logger;
  identity: IdentityProvider;
  mailer: Mailer;
  /** #997 (ADR-0109): the DNS, asked for a domain's TXT records when an Owner verifies it. */
  domainRecords: DomainRecords;
  /** Every provider of models; the agent form offers the models of all of them (#16). */
  modelProviders: ModelProvider[];
  /** Starts the durable execution of a run (#18): Temporal, behind our port. */
  runLauncher: RunLauncher;
  /** ADR-0123: the clock of the Routines on a schedule: Temporal's Schedules, behind our port. */
  routineScheduler: RoutineScheduler;
  /**
   * #383 (P1 of epic #4): how many agents a person's message may call, and how many requests may wait for one agent
   * in a Room; past either, the whole message is refused.
   */
  agentRequestCaps: { messageMaxAgents: number; agentMaxQueuedRuns: number };
  /**
   * #1332 (ADR-0151): whether running out of credits stops a Run (`BILLING_ENFORCEMENT`), and how many millicredits a
   * Run holds from its admission to its end. Absent, as `off`: every use is debited in shadow and nothing is refused.
   */
  billing?: BillingEnforcement | undefined;
  /** The data sources and the tree of nodes the Core indexed (#245): what a Collection is chosen from. */
  libraryIndex: LibraryIndex;
  /** The sources the Connectors keep (#246): the files an Owner sends, on their way to the Core. */
  librarySources: LibrarySources;
  /** What a file sent to the Library may be (#246): its largest size, in bytes, and its types. */
  libraryUpload: { maxBytes: number; kinds: LibraryFileKind[] };
  /** #709: the files sent with the Rooms' messages, kept by the Connectors out of the Core. */
  messageAttachments: MessageAttachments;
  /** The vault of the Connections' credentials (#247): it alone talks OAuth to Notion and Google and keeps the tokens. */
  connectionCredentials: ConnectionCredentials;
  /** The remote MCP servers the Tools are bound to (#382): the API lists their operations with the token it receives. */
  toolServer: ToolServer;
  /** #642 (ADR-0077): the Run Worker lists the operations of a Tool connected by OAuth, whose token the API never reads. */
  toolOperations: ToolOperations;
  /** #709 (d), ADR-0084: a draft rewritten by the workspace's model, on the Run Worker. */
  draftRewriter: DraftRewriter;
  /** #761, ADR-0083: Metis in the agent's editor, answered by the workspace's model on the Run Worker. */
  agentAssistant: AgentAssistant;
  /**
   * #642: the OAuth clients the catalog of Tools registered ahead of time, by the MCP server's address; the client of a
   * server listed here goes with every authorization at it (#628), so the vault never registers a dynamic one instead.
   */
  toolCatalogClients: Array<{ serverUrl: string; client: CatalogClient }>;
  /**
   * ADR-0124: browser notifications, when the server has VAPID keys; without them no notification is sent and the web
   * offers none.
   */
  webPush?: WebPush | undefined;
  /**
   * #1074 (ADR-0127): who creates a workspace from the web: `invite`, only who holds a sign-up invite from the operator;
   * `open`, anyone signed in.
   */
  signUp: SignUpMode;
  /**
   * #1413 (ADR-0173): with open sign-up, how many workspaces one network address may try to create a day, and how many
   * all of them together: the daily budget of new Trials.
   */
  signUpLimits: { perIpPerDay: number; perDay: number };
  /** The web's origin (`https://app.example`): the links in emails point to it. */
  webOrigin: string;
  /**
   * How long after an Owner's recorded opening of a Room they are not in another reading of it is the same session and
   * records nothing (#21): reconnections, reloads and pages of history.
   */
  ownerOpeningWindowMs: number;
  /** The readers of the Rooms followed on this instance (#517): one per process, shared by all its streams. */
  roomReaders: RoomReaders;
  /**
   * #1043, #1217: the agents' turns in the calls: on the API, the calls' workflows; on the Run Worker (`CALLS=on`), the
   * participation gate and the notes. Absent, no call's workflow runs.
   */
  calls?: CallServices;
  /**
   * #1328 (ADR-0117), on the Run Worker only: the judge of a line no rule of the turn decides, in a Room's chat and in a
   * call (two or more people, no agent named); unset, such a line stays between the people.
   */
  turnJudge?: TurnJudge;
  /**
   * ADR-0168, on the Run Worker only: the cheap model that classifies the operations of the Tools no rule classified.
   * Absent, they stay `sensitive` until an Owner classifies them.
   */
  operationJudge?: ToolOperationJudge;
  /**
   * #1328, on the API only: starts on the Run Worker the turn of a Room's agents after a person's message that
   * @mentions none; absent, only a mention calls an agent in the chat.
   */
  chatTurns?: ChatTurnLauncher;
  /**
   * #1214 (ADR-0138): the media server of the calls inside a Room, where its members and its agents speak; absent, the
   * calls are off and their routes answer 404.
   */
  callMedia?: CallMedia;
  /**
   * #1268: takes a person who stopped being an active member of Rooms out of their ongoing calls, as the calls module
   * hands it in (`withCallExits`); absent, nobody is taken out but by the check of who enters.
   */
  callExits?: CallExits;
  /**
   * #1216 (ADR-0140), on the API only: the token the call's voice bridge sends on its internal routes; absent, they
   * answer 404.
   */
  callBridgeToken?: string;
  /**
   * ADR-0159 (#1350), on the API only: the token the API sends the Connectors (`CONNECTORS_API_TOKEN`), which they send
   * back on the one internal route they call; absent, it answers 404.
   */
  connectorsToken?: string;
  /**
   * #1232, on the API only: the Agora team's address the people's feedback is emailed to; absent, the feedback routes
   * answer 404 and the web offers no "Send feedback".
   */
  feedbackEmailTo?: string;
  /**
   * #1230 (ADR-0143), on the API only: the meeting gateway that takes a call's agents to an external meeting (Google
   * Meet, Zoom, Teams); absent, a call with a meeting link is not offered. It needs the call media too.
   */
  meetingGateway?: MeetingGateway;
  /**
   * #1243 (ADR-0144), on the API only: the token the meeting gateway sends on its internal routes; absent, they answer
   * 404.
   */
  meetingGatewayToken?: string;
  /**
   * ADR-0150, on the API only: the payment provider (Stripe) that charges for the paid plans; absent, the checkout
   * and the payment webhooks answer 404.
   */
  payments?: PaymentProvider;
};

/** #1043: what the calls need beyond the rest of the dependencies. */
type CallServices = {
  /** On the API only: the calls' workflows (#1217: told of each line and of each reply the voice bridge said). */
  sessions?: CallSessions;
  /** #1307: how long a question to the group waits for a person to answer it before an agent does. */
  questionWaitMs?: number;
  /** On the Run Worker only: the notes of a call that ended (summary, decisions, tasks, open questions). */
  notesWriter?: MeetingNotesWriter;
  /**
   * #1043 (F8), on the API only: calendar invites by email: the domain of the agents' invite addresses, and the secret
   * the email worker signs each invite with.
   */
  calendarInvites?: { domain: string; secret: string };
  /** How the agents enter a call uncalled (ADR-0117): speak when sure (the default), only raise a hand, or never. */
  proactivity?: "speak" | "raise_hand" | "off";
};

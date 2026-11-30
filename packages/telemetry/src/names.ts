/**
 * ADR-0014: the only file that writes the name of a span attribute, of a span or of a trace field in the logs. The
 * OpenTelemetry conventions still rename attributes between versions, and the instrumentations that emit them are
 * 0.x packages; when a name changes, it changes here.
 *
 * The lists below are what may leave the process. Adding a name to them is a privacy decision: it needs review.
 */

/** ADR-0076: non-secret subscription metadata, never an account or a credential. */
export const ATTR_AGORA_RUN_BILLING = "agora.run.billing";
export const ATTR_GEN_AI_PROVIDER_NAME = "gen_ai.provider.name";
/** #1225 (ADR-0141): how a call reached its provider, `gateway` or `direct`; never an address nor a key. */
export const ATTR_AGORA_MODEL_ROUTE = "agora.model.route";
export const ATTR_AGORA_CREDENTIAL_REFRESH_RESULT = "agora.credentials.refresh.result";
export const METRIC_SUBSCRIPTION_REFRESHES = "agora.subscription.credentials.refreshes";

export const ATTR_HTTP_REQUEST_METHOD = "http.request.method";
export const ATTR_HTTP_ROUTE = "http.route";
export const ATTR_HTTP_RESPONSE_STATUS_CODE = "http.response.status_code";
export const ATTR_ERROR_TYPE = "error.type";
/** The convention's `error.type` when nothing names the failure. */
export const ERROR_TYPE_OTHER = "_OTHER";
export const ATTR_DB_OPERATION_NAME = "db.operation.name";
export const ATTR_DB_COLLECTION_NAME = "db.collection.name";
/** Emitted by the pg instrumentation and never exported: it is read only to find the operation and the table. */
export const ATTR_DB_QUERY_TEXT = "db.query.text";

/**
 * The model's call, by the generative AI convention (still in development: these are the names that move). Never
 * `gen_ai.input.messages`, `gen_ai.output.messages` nor `gen_ai.system_instructions`, which hold the conversation.
 */
export const GEN_AI_OPERATION_CHAT = "chat";
export const ATTR_GEN_AI_OPERATION_NAME = "gen_ai.operation.name";
export const ATTR_GEN_AI_REQUEST_MODEL = "gen_ai.request.model";
export const ATTR_GEN_AI_TTFT = "gen_ai.response.time_to_first_token";
export const ATTR_AGORA_GEN_AI_LAST_TOKEN = "agora.gen_ai.time_to_last_token";
/**
 * Every input token, the cached ones included, as the convention asks
 * (https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/registry/attributes/gen-ai.md).
 */
export const ATTR_GEN_AI_USAGE_INPUT_TOKENS = "gen_ai.usage.input_tokens";
export const ATTR_GEN_AI_USAGE_OUTPUT_TOKENS = "gen_ai.usage.output_tokens";
/** #1302: of the output tokens, those the model spent reasoning; only the count, never the reasoning (ADR-0014). */
export const ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS = "gen_ai.usage.reasoning.output_tokens";
/** Of the input tokens, those served from the provider's cache. */
export const ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS = "gen_ai.usage.cache_read.input_tokens";
/**
 * Of the input tokens, those written to the provider's cache. `gen_ai.usage.cache_creation.input_tokens` before the
 * convention moved to its own repository; that is still the name in `@opentelemetry/semantic-conventions` 1.43.
 */
export const ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS = "gen_ai.usage.cache_write.input_tokens";
/** The convention has no name for the cost; ours, in US dollars, as the provider prices the call. */
export const ATTR_AGORA_GEN_AI_COST_USD = "agora.gen_ai.cost_usd";
/** #1313: the version of Agora's price table that priced the call (a date); never a price nor a model's content. */
export const ATTR_AGORA_PRICE_VERSION = "agora.price.version";
/**
 * #315: the tokens, as the run estimates them, of the section before the agent's instructions (the date, the Room and
 * who is in it); a count, never the section, which holds the names.
 */
export const ATTR_AGORA_RUN_CONTEXT_SECTION_TOKENS = "agora.run.context_section.tokens";
/** #1028: estimated sizes of A, B, C and D; never their content. */
export const CONTEXT_BAND_ATTRIBUTES = {
  fixed: "agora.run.context.fixed.tokens",
  snapshot: "agora.run.context.snapshot.tokens",
  conversation: "agora.run.context.conversation.tokens",
  dynamic: "agora.run.context.dynamic.tokens",
} as const;

/**
 * #250: a call of a tool of a run, by the same convention: the tool's name, a name of our code, and how many results
 * it gave the model. Never `gen_ai.tool.call.arguments` nor `gen_ai.tool.call.result`, which hold the query and what
 * the tool read.
 */
export const GEN_AI_OPERATION_EXECUTE_TOOL = "execute_tool";
export const ATTR_GEN_AI_TOOL_NAME = "gen_ai.tool.name";
export const ATTR_AGORA_TOOL_RESULT_COUNT = "agora.tool.result_count";
/** #319: how many chunks a search asked the Core for, and whether it was cut by time; never the period itself. */
export const ATTR_AGORA_TOOL_TOP_K = "agora.tool.top_k";
export const ATTR_AGORA_TOOL_TIME_CUT = "agora.tool.time_cut";
/** #307: how many results of the call the Room Output Gate left out (G2): a count, never which. */
export const ATTR_AGORA_TOOL_RESULT_DROPPED = "agora.tool.result_dropped";
/** #385: how long a wait for another run (`wait_for_run`) waited, in milliseconds; never the reply it got. */
export const ATTR_AGORA_TOOL_WAITED_MS = "agora.tool.waited_ms";
/** A tool's name: an identifier of our code (`search_library`). */
export const TOOL_NAME = /^[a-z][a-z0-9_]*$/;
/**
 * #384: a call of an operation of a Tool: `execute_tool mcp`, with the kind, the Tool's id (`tool_…`), the operation's
 * name (configuration of the workspace, as its server lists it) and how it ended, a code. Never the Tool's name, which
 * an Owner wrote, an argument nor the result.
 */
export const TOOL_KIND_MCP = "mcp";
export const ATTR_AGORA_TOOL_KIND = "agora.tool.kind";
export const ATTR_AGORA_TOOL_ID = "agora.tool.id";
export const ATTR_AGORA_TOOL_OPERATION = "agora.tool.operation";
export const ATTR_AGORA_TOOL_OUTCOME = "agora.tool.outcome";
export const TOOL_ID = /^tool_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An MCP tool's name as the specification allows it: letters, digits, `_`, `-` and `.`, up to 128. */
export const TOOL_OPERATION = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * #22: the run a span belongs to, as the API names it (`run_…`). Never `run_id` nor `runId`: the Temporal interceptor
 * writes its own execution's id under those.
 */
export const ATTR_AGORA_RUN_ID = "agora.run.id";
/** #233: the run a run launched again by "Try again" repeats, as the API names it (`run_…`). */
export const ATTR_AGORA_RUN_RETRY_OF = "agora.run.retry_of";
/** A run's id, as the API and its workflow name it (ADR-0013, `runWorkflowId`). */
export const RUN_ID = /^run_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The workflow's id, set by the Temporal interceptor (`@temporalio/interceptors-opentelemetry-v2`): `run_…` or the
 * queue's, ids only, and what finds the workflow in Temporal.
 */
export const ATTR_TEMPORAL_WORKFLOW_ID = "temporalWorkflowId";
/**
 * The operations the Temporal interceptor names its spans by, followed by `:` and the type of the workflow, activity
 * or signal, which are names in our code. The ones of updates and of Nexus are left out: we use neither.
 */
export const TEMPORAL_SPAN_OPERATIONS: ReadonlySet<string> = new Set([
  "StartWorkflow",
  "SignalWorkflow",
  "SignalWithStartWorkflow",
  "QueryWorkflow",
  "DescribeWorkflow",
  "CancelWorkflow",
  "TerminateWorkflow",
  "HandleSignal",
  "HandleQuery",
  "RunWorkflow",
  "StartChildWorkflow",
  "StartActivity",
  "RunActivity",
  "ContinueAsNew",
]);

/**
 * #1078: a heartbeat of each process, 1 at every export and without attributes. The absence alerts of `docs/alerts.md`
 * read it: a counter only shows after its first event, so without it an idle process and a dead one look the same.
 */
export const METRIC_PROCESS_UP = "agora.process.up";

/**
 * #22: the metrics of the runs and their attributes. Every attribute value comes from our code: a state, an outcome
 * code, a model's id from the providers' list or a workspace's id; never anything a person wrote.
 */
export const METRIC_RUN_COUNT = "agora.run.count";
export const METRIC_RUN_DURATION = "agora.run.duration";
export const METRIC_RUN_COST = "agora.run.cost";
export const METRIC_RUN_TOKEN_USAGE = "agora.run.token.usage";
export const ATTR_AGORA_RUN_STATUS = "agora.run.status";
export const ATTR_AGORA_RUN_OUTCOME = "agora.run.outcome";
/** The outcome of a run done before #19, which kept none. */
export const OUTCOME_NONE = "none";
export const ATTR_AGORA_WORKSPACE_ID = "agora.workspace.id";
/** The convention's token type (`gen_ai.token.type`): input or output. */
export const ATTR_GEN_AI_TOKEN_TYPE = "gen_ai.token.type";
export const GEN_AI_TOKEN_TYPE_INPUT = "input";
export const GEN_AI_TOKEN_TYPE_OUTPUT = "output";

/**
 * #244: the metrics of the Connectors' upsert queue. The attributes are how the upsert ended and, when it failed, the
 * code of its reason, codes of our own; never the document's text, title or key.
 */
export const METRIC_UPSERT_COUNT = "agora.upsert.count";
export const METRIC_UPSERT_ATTEMPTS = "agora.upsert.attempts";
export const METRIC_UPSERT_QUEUE_DURATION = "agora.upsert.queue.duration";
export const ATTR_AGORA_UPSERT_STATUS = "agora.upsert.status";
/** #325: why an upsert failed for good, on its count: a code of our own or of the Core's, never the Core's message. */
export const ATTR_AGORA_UPSERT_FAILURE_CODE = "agora.upsert.failure_code";

/**
 * #325: the recovery of upsert launches. The upserts it launched again, by result (`launched`, `uncertain`), and the
 * queued upserts whose launch Temporal has not confirmed, by number and by the age of the oldest in seconds: counts of
 * the whole queue, never a workspace nor an upsert (ADR-0014).
 */
export const METRIC_UPSERT_LAUNCH_RECOVERIES = "agora.upsert.launch.recoveries";
export const ATTR_AGORA_UPSERT_LAUNCH_RESULT = "agora.upsert.launch.result";
export const METRIC_UPSERT_LAUNCH_UNCONFIRMED = "agora.upsert.launch.unconfirmed";
export const METRIC_UPSERT_LAUNCH_UNCONFIRMED_AGE = "agora.upsert.launch.unconfirmed.age";

/**
 * #251: the calls the Connectors make to Notion, by result (`ok`, `rate_limited`, `unauthorized`, `not_found`,
 * `failed`): never the workspace, the page nor its title (ADR-0014).
 */
export const METRIC_NOTION_CALLS = "agora.notion.calls";
export const ATTR_AGORA_NOTION_RESULT = "agora.notion.result";

/**
 * #252: how far behind Notion a connector's incremental cycle starts, the time since the look of the cycle before, in
 * seconds: the most an edit waits to be read. No workspace nor connector (ADR-0014).
 */
export const METRIC_NOTION_CYCLE_LAG = "agora.notion.cycle.lag";

/**
 * #253: the calls the Connectors make to Google, by API (`drive`, `sheets`) and result (`ok`, `rate_limited`,
 * `unauthorized`, `not_found`, `too_large`, `membership_required`, `unavailable`): never the workspace, the file nor
 * its name (ADR-0014).
 */
export const METRIC_DRIVE_CALLS = "agora.drive.calls";
export const ATTR_AGORA_DRIVE_API = "agora.drive.api";
export const ATTR_AGORA_DRIVE_RESULT = "agora.drive.result";

/** #254: the lag of each incremental cycle of a Google Drive connector, in seconds, the time since the one before. */
export const METRIC_DRIVE_CYCLE_LAG = "agora.drive.cycle.lag";

/**
 * #317: the syncs of the Connectors that became delayed by a failure that may resolve itself, by provider (`notion`,
 * `google_drive`) and reason, the code of the last attempt (`notion_unavailable`, `core_unavailable`, …): never the
 * workspace nor the connector (ADR-0014).
 */
export const METRIC_CONNECTORS_SYNC_DELAYED = "agora.connectors.sync.delayed";
export const ATTR_AGORA_CONNECTORS_PROVIDER = "agora.connectors.provider";
export const ATTR_AGORA_CONNECTORS_DELAY_REASON = "agora.connectors.delay_reason";

/**
 * #245: the access granted to Collections that is active now, across the workspaces: never a workspace's id as an
 * attribute (ADR-0014). A workspace's own count is in the log line of each grant and revocation.
 */
export const METRIC_LIBRARY_GRANT_ACTIVE = "agora.library.grant.active";

/** #246: the files sent to the Library, by outcome only; never the workspace, the name nor the size (ADR-0014). */
export const METRIC_LIBRARY_UPLOAD_COUNT = "agora.library.upload.count";
export const ATTR_AGORA_LIBRARY_UPLOAD_OUTCOME = "agora.library.upload.outcome";

/**
 * #652: the answers that the Library is unavailable, by the service that was down (`core`, `connectors`,
 * `credentials`): never the workspace, the route's ids nor anything of the request (ADR-0014).
 */
export const METRIC_LIBRARY_UNAVAILABLE_COUNT = "agora.library.unavailable.count";
export const ATTR_AGORA_LIBRARY_SERVICE = "agora.library.service";

/**
 * #316: the files and the Connections an Owner removed from the Library, by what was removed (`file`, `connection`)
 * and the outcome (`removed`, or the code of why not): never the workspace, the name nor the title (ADR-0014).
 */
export const METRIC_LIBRARY_REMOVAL_COUNT = "agora.library.removal.count";
export const ATTR_AGORA_LIBRARY_REMOVAL_TARGET = "agora.library.removal.target";
export const ATTR_AGORA_LIBRARY_REMOVAL_OUTCOME = "agora.library.removal.outcome";
/**
 * #255: the reconnections of a Connection whose credential stopped working, by provider and outcome: `reconnected` or
 * the refusal's code, all of them ours. Never the workspace, the Connection nor the account (ADR-0014).
 */
export const METRIC_LIBRARY_CONNECTION_RECONNECT_COUNT = "agora.library.connection.reconnect.count";
export const ATTR_AGORA_CONNECTION_PROVIDER = "agora.connection.provider";
export const ATTR_AGORA_CONNECTION_RECONNECT_OUTCOME = "agora.connection.reconnect.outcome";
/**
 * #304: the members suspended in a Room for losing access to a Collection it requires, and those back once they read
 * all of them. Never the workspace, the Room nor the person (ADR-0014): those are in the log line of each.
 */
export const METRIC_ROOM_MEMBER_SUSPENDED = "agora.room.member.suspended";
export const METRIC_ROOM_MEMBER_REINSTATED = "agora.room.member.reinstated";

/**
 * #383: each run's wait in its Room's schedule, from when it was asked for to when it worked, and how many runs worked
 * in the Room as it started. Neither carries an attribute: never the workspace, the Room, the agent nor the run.
 */
export const METRIC_SCHEDULE_WAIT = "agora.schedule.wait";
export const METRIC_SCHEDULE_ACTIVE = "agora.schedule.active";

/** #386: approvals of the runs' writes decided, by decision, the time to it, and the actions by how they ended. */
export const METRIC_APPROVAL_COUNT = "agora.approval.count";
export const METRIC_APPROVAL_WAIT = "agora.approval.wait";
export const ATTR_AGORA_APPROVAL_DECISION = "agora.approval.decision";
export const METRIC_ACTION_COUNT = "agora.action.count";
export const ATTR_AGORA_ACTION_STATUS = "agora.action.status";

/**
 * ADR-0168: the approved writes of the runs' Tools that ended, by what let each one run (`person`, asked in the Room;
 * `rule`, a standing "Always allow"; `level`, the agent's "Read and write") and how it ended (`agora.action.status`),
 * and the operations of the Tools classified, by where the class
 * came from (`annotation`, `verb`, `judge`). Never the workspace, the Tool, the operation nor an argument.
 */
export const METRIC_TOOL_WRITE_COUNT = "agora.tool.write.count";
export const ATTR_AGORA_TOOL_WRITE_APPROVED_BY = "agora.tool.write.approved_by";
export const ATTR_AGORA_TOOL_ACCESS_LEVEL = "agora.tool.access_level";
export const METRIC_TOOL_OPERATION_CLASSIFIED = "agora.tool.operation.classified";
export const ATTR_AGORA_TOOL_OPERATION_SOURCE = "agora.tool.operation.source";

/** #388: the notices sent to people inside the product, by kind only; never the workspace (E10 of epic #4). */
export const METRIC_ATTENTION_SENT = "agora.attention.sent";
export const ATTR_AGORA_ATTENTION_KIND = "agora.attention.kind";

/**
 * #986 (ADR-0110): the calls of a run that read the Room's own history (`search_room_history`, `read_room_messages`),
 * a histogram of how many messages each gave the model, by tool. Never the query, a message, the run nor the Room.
 */
export const METRIC_MEMORY_RECALL = "agora.memory.recall";

/**
 * #322: the changes carrying a cookie the API refused because they did not come from the app's origin (ADR-0055), by
 * reason only: `missing`, `null` or `untrusted`. Never the origin sent, the cookie, the route nor the person.
 */
export const METRIC_HTTP_ORIGIN_REFUSAL = "agora.http.origin.refusal";
export const ATTR_AGORA_ORIGIN_REFUSAL_REASON = "agora.origin.refusal_reason";

/**
 * #250: the calls of the tools of the runs, by tool and by result (`found`, `empty`, `failed`), and the citations of
 * the replies and the marks of refs the run never received, dropped from them, by count only. Never the run, the Room,
 * the workspace, the query nor a chunk (ADR-0014).
 */
export const METRIC_RUN_TOOL_CALL_COUNT = "agora.run.tool.call.count";
export const ATTR_AGORA_TOOL_RESULT = "agora.tool.result";
export const METRIC_RUN_CITATION_COUNT = "agora.run.citation.count";
export const METRIC_RUN_CITATION_DROPPED = "agora.run.citation.dropped";

/**
 * #305: what the Room Output Gate decided on a post (`released`, `redone`), on the span of the post and in a counter by
 * decision, and how many times the run had been redone by then, on the span only. Codes and a count, never the reply.
 */
export const METRIC_GATE_DECISION_COUNT = "agora.gate.decision.count";
export const ATTR_AGORA_GATE_DECISION = "agora.gate.decision";
export const ATTR_AGORA_GATE_REDO_COUNT = "agora.gate.redo_count";
/** #308: why the gate redid or held a reply: `permissions_changed` or `citation_outside_room`. */
export const ATTR_AGORA_GATE_REASON = "agora.gate.reason";
/** #307: the results of the runs' tool calls that G2 left out, none of the Room's Collections covering them, by tool. */
export const METRIC_GATE_TOOL_RESULT_DROPPED = "agora.gate.tool_result.dropped";

/**
 * #302: the Output Checker's step, in shadow (ADR-0057): a span named `output_check` with how it judged the reply
 * (`passed`, `flagged`, `failed`), its score, its latency and, for a failure, why (`timeout`, `error`); and the
 * verdicts recorded, counted by verdict, with a histogram of their latency. Never the reply nor a chunk, nor the run,
 * the Room or the workspace in a metric (ADR-0014): the span carries the run's id, as every span of a run.
 */
export const SPAN_OUTPUT_CHECK = "output_check";
export const ATTR_AGORA_OUTPUT_CHECK_VERDICT = "agora.output_check.verdict";
export const ATTR_AGORA_OUTPUT_CHECK_SCORE = "agora.output_check.score";
export const ATTR_AGORA_OUTPUT_CHECK_LATENCY_MS = "agora.output_check.latency_ms";
export const ATTR_AGORA_OUTPUT_CHECK_REASON = "agora.output_check.reason";
export const METRIC_OUTPUT_CHECK_COUNT = "agora.output_check.count";
export const METRIC_OUTPUT_CHECK_DURATION = "agora.output_check.duration";

/**
 * #382: a Tool's MCP server asked for its operations (ADR-0063): a span named `tool_server.list` with the outcome
 * (`ok`, `server_refused`, `token_refused`, `server_unavailable`) and how many operations it offers; and every request
 * to a Tool's server counted by what it asked (`list`) and its outcome. Never the address, the account nor the token,
 * nor the Tool or the workspace in a metric (ADR-0014).
 */
export const SPAN_TOOL_SERVER_LIST = "tool_server.list";
export const ATTR_AGORA_TOOL_SERVER_OUTCOME = "agora.tool_server.outcome";
export const ATTR_AGORA_TOOL_SERVER_OPERATION_COUNT = "agora.tool_server.operation_count";
/** #1402: how many of the operations listed no run can be offered, their input schema being invalid; a count only. */
export const ATTR_AGORA_TOOL_SERVER_INVALID_OPERATION_COUNT = "agora.tool_server.invalid_operation_count";
export const ATTR_AGORA_TOOL_SERVER_REQUEST = "agora.tool_server.request";
export const METRIC_TOOL_SERVER_CALL_COUNT = "agora.tool_server.call.count";

/** The fields that link a log line to its trace, in the standard output. OTLP log records carry them natively. */
export const LOG_TRACE_ID = "trace_id";
export const LOG_SPAN_ID = "span_id";

export const ALLOWED_SPAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  ATTR_AGORA_RUN_BILLING,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_AGORA_MODEL_ROUTE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_ROUTE,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_ERROR_TYPE,
  // What the database did, never the SQL text nor its parameters.
  "db.system.name",
  "db.namespace",
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_COLLECTION_NAME,
  // Where a call went: host and port, never a path nor a query string.
  "server.address",
  "server.port",
  ATTR_TEMPORAL_WORKFLOW_ID,
  ATTR_AGORA_RUN_ID,
  // The model's call: which model, how many tokens and how much it cost; never what was said.
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_TTFT,
  ATTR_AGORA_GEN_AI_LAST_TOKEN,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS,
  ATTR_AGORA_GEN_AI_COST_USD,
  ATTR_AGORA_PRICE_VERSION,
  ATTR_AGORA_RUN_CONTEXT_SECTION_TOKENS,
  ...Object.values(CONTEXT_BAND_ATTRIBUTES),
  // A tool's call: which tool and how many results; never the query nor what it read (#250). A search's top-k and
  // whether it was cut by time (#319).
  ATTR_GEN_AI_TOOL_NAME,
  ATTR_AGORA_TOOL_RESULT_COUNT,
  ATTR_AGORA_TOOL_TOP_K,
  ATTR_AGORA_TOOL_TIME_CUT,
  // How many of its results the Room Output Gate left out (#307).
  ATTR_AGORA_TOOL_RESULT_DROPPED,
  // How long a wait for another run waited (#385).
  ATTR_AGORA_TOOL_WAITED_MS,
  // The Output Checker's verdict, as codes and numbers; never the reply nor the chunks it read (#302).
  ATTR_AGORA_OUTPUT_CHECK_VERDICT,
  ATTR_AGORA_OUTPUT_CHECK_SCORE,
  ATTR_AGORA_OUTPUT_CHECK_LATENCY_MS,
  ATTR_AGORA_OUTPUT_CHECK_REASON,
  // A Tool's server read: its outcome and how many operations it offers; never its address nor the token (#382).
  ATTR_AGORA_TOOL_SERVER_OUTCOME,
  ATTR_AGORA_TOOL_SERVER_OPERATION_COUNT,
  ATTR_AGORA_TOOL_SERVER_INVALID_OPERATION_COUNT,
]);

/** An exception event keeps only its type: the message and the stack can repeat what a person wrote. */
export const ALLOWED_EVENT = "exception";
export const ALLOWED_EVENT_ATTRIBUTES: ReadonlySet<string> = new Set(["exception.type"]);

/** HTTP methods as the convention names them; any other method is recorded as `_OTHER`. */
export const HTTP_METHODS: ReadonlySet<string> = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE",
]);
export const HTTP_METHOD_OTHER = "_OTHER";

/** SQL operations that may name a span; anything else becomes `QUERY`. */
export const SQL_OPERATIONS: ReadonlySet<string> = new Set([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "WITH",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "SET",
  "LOCK",
]);
export const SQL_OPERATION_OTHER = "QUERY";

/** Names of spans the pg instrumentation opens around a connection; they carry no data. */
export const PG_CONNECTION_SPANS: ReadonlySet<string> = new Set(["pg.connect", "pg-pool.connect"]);
/** The prefix of the pg instrumentation's query spans, which this package renames `<operation> <table>`. */
export const PG_QUERY_SPAN_PREFIX = "pg.query";

/** The name a span gets when its own name is not one of the known shapes. */
export const UNKNOWN_SPAN_NAME = "span";

/** #303: the requests of access to the Owners, by result: `ok`, `resent` or the code of the refusal. */
export const METRIC_ROOM_ACCESS_REQUEST_COUNT = "agora.room.access_request.count";
export const ATTR_AGORA_ACCESS_REQUEST_RESULT = "agora.access_request.result";

/** #1405: the Owners' decisions on agents' requests for a Tool, by result: `accepted`, `declined` or a refusal's code. */
export const METRIC_TOOL_REQUEST_DECISION_COUNT = "agora.tool_request.decision.count";
export const ATTR_AGORA_TOOL_REQUEST_DECISION = "agora.tool_request.result";

/** #1232: the feedbacks people sent the Agora team, by kind: `problem`, `idea` or `other`. Never the text. */
export const METRIC_FEEDBACK_SENT_COUNT = "agora.feedback.sent.count";
export const ATTR_AGORA_FEEDBACK_KIND = "agora.feedback.kind";

/** #651: the searches of Work, by whether they found something: `found` or `empty`. Never the query. */
export const METRIC_WORK_SEARCH_COUNT = "agora.work.search.count";
export const ATTR_AGORA_WORK_SEARCH_RESULT = "agora.work_search.result";

/**
 * #984: the calls of runs whose conversation was cut to the model's budget, by model: a count, never the Room, the run
 * nor a message.
 */
export const METRIC_RUN_CONTEXT_CUT = "agora.run.context.cut";

/**
 * #1403 (ADR-0167): the deferred tools a run loaded, a distribution by model: a count, never a tool's name,
 * the Room nor the run.
 */
export const METRIC_RUN_TOOLS_LOADED_COUNT = "agora.run.tools.loaded.count";

/** #387: runs a person stopped or removed from the queue, by the state each was in when it was stopped. */
export const METRIC_RUN_STOP_COUNT = "agora.run.stop.count";
export const ATTR_AGORA_RUN_STOPPED_FROM = "agora.run.stopped_from";

/** #709: the files sent with the Rooms' messages, by outcome only; never the workspace, the Room, the name nor the size. */
export const METRIC_ROOM_ATTACHMENT_UPLOAD_COUNT = "agora.room.attachment.upload.count";
export const ATTR_AGORA_ROOM_ATTACHMENT_UPLOAD_OUTCOME = "agora.room.attachment.upload.outcome";

/** #709 (d): the drafts rewritten by the workspace's model, by outcome only; never the draft nor the rewrite. */
export const METRIC_ROOM_DRAFT_REWRITE_COUNT = "agora.room.draft_rewrite.count";
export const ATTR_AGORA_ROOM_DRAFT_REWRITE_OUTCOME = "agora.room.draft_rewrite.outcome";

/** ADR-0135: the direct messages opened, by result only (`created` or `found`); never a person nor the workspace. */
export const METRIC_DIRECT_MESSAGE_OPENED = "agora.direct_message.opened";
export const ATTR_AGORA_DIRECT_MESSAGE_RESULT = "agora.direct_message.result";

/**
 * ADR-0137: the profile photos fetched at a login, by provider and result (`stored`, `none` or `failed`); never the
 * person, the photo nor its address.
 */
export const METRIC_PROFILE_PHOTO_FETCHED = "agora.profile_photo.fetched";
export const ATTR_AGORA_PROFILE_PHOTO_PROVIDER = "agora.profile_photo.provider";
export const ATTR_AGORA_PROFILE_PHOTO_RESULT = "agora.profile_photo.result";

/** ADR-0112: closed memory recall scope; never a Room or person identifier. */
export const ATTR_AGORA_MEMORY_SCOPE = "agora.memory.scope";

/** ADR-0116: automatic Room memory only; recall and Run usage retain their existing instruments. */
export const MEMORY_METRICS = {
  operations: "agora.memory.operation.count",
  conflicts: "agora.memory.conflict.count",
  lifecycle: "agora.memory.lifecycle.count",
  quality: "agora.memory.quality.count",
  batches: "agora.memory.batch.count",
  coverage: "agora.memory.coverage.events",
  lag: "agora.memory.coverage.lag",
  saturation: "agora.memory.saturation.count",
  size: "agora.memory.size",
  tokens: "agora.memory.token.usage",
  cost: "agora.memory.cost",
  usage: "agora.memory.model_call.count",
  propagation: "agora.memory.propagation.count",
  invalidation: "agora.memory.invalidation.count",
  alerts: "agora.memory.alert.count",
} as const;
export const MEMORY_ATTRIBUTES = {
  operation: "agora.memory.operation",
  outcome: "agora.memory.outcome",
  reason: "agora.memory.reason",
  stage: "agora.memory.stage",
  configuration: "agora.memory.configuration",
  prompt: "agora.memory.prompt.version",
  policy: "agora.memory.policy.version",
  qualitySource: "agora.memory.quality.source",
  cache: "agora.memory.cache.status",
  cost: "agora.memory.cost.status",
  measure: "agora.memory.measure",
} as const;

// #1217: the latency of an agent's spoken reply in a call, hop by hop, from the end of the person's question to the
// first sound of the reply. Ids and times only, never what was said (ADR-0014).
export const METRIC_CALL_REPLY_HOP_DURATION = "agora.call.reply.hop.duration";
export const ATTR_AGORA_CALL_REPLY_HOP = "agora.call.reply.hop";
// #1218 (ADR-0139): what the bridge did with each delegation of an agent's speech-to-speech voice. Counts only.
export const METRIC_CALL_VOICE_DELEGATION_COUNT = "agora.call.voice.delegation.count";
export const ATTR_AGORA_CALL_VOICE_DELEGATION_OUTCOME = "agora.call.voice.delegation.outcome";

/** ADR-0146: the credit ledger's entries written, by kind only; never the workspace nor an amount. */
export const METRIC_CREDIT_ENTRY_COUNT = "agora.credit.entry.count";
export const ATTR_AGORA_CREDIT_ENTRY_KIND = "agora.credit.entry.kind";

/**
 * #1321 (ADR-0148): the usage events recorded, by what used (`run`, today) and whether the usage is known. Two closed
 * values; never a workspace, a Run or a count of tokens.
 */
export const METRIC_BILLING_USAGE_EVENTS = "agora.billing.usage_events";
export const ATTR_AGORA_USAGE_SOURCE = "agora.usage.source";
export const ATTR_AGORA_USAGE_KNOWN = "agora.usage.known";

// ADR-0150: the payment provider's webhooks, counted by the event's kind and what became of it; never the workspace,
// the customer or an amount.
export const METRIC_PAYMENT_WEBHOOK_COUNT = "agora.payment.webhook.count";
export const ATTR_AGORA_PAYMENT_EVENT_KIND = "agora.payment.event.kind";
export const ATTR_AGORA_PAYMENT_WEBHOOK_RESULT = "agora.payment.webhook.result";

// ADR-0152: the workspace plan's transitions, by who made them (`stripe`, `operator`, `system`) and the status
// reached; never the workspace, the plan's owner or an amount.
export const METRIC_PLAN_TRANSITION_COUNT = "agora.billing.plan.transition.count";
export const ATTR_AGORA_PLAN_TRANSITION_SOURCE = "agora.billing.plan.transition.source";
export const ATTR_AGORA_PLAN_STATUS = "agora.billing.plan.status";

// #1414 (ADR-0174): the onboarding's lifecycle emails, by kind and outcome (`sent`, `not_sent`, `failed`), and the two
// activation signals: the first value, with the seconds since the workspace was created, and "activated". Never the
// workspace, the person or the address.
export const METRIC_ONBOARDING_LIFECYCLE_EMAIL_COUNT = "agora.onboarding.lifecycle_email.count";
export const ATTR_AGORA_LIFECYCLE_EMAIL_KIND = "agora.onboarding.lifecycle_email.kind";
export const ATTR_AGORA_LIFECYCLE_EMAIL_OUTCOME = "agora.onboarding.lifecycle_email.outcome";
export const METRIC_ONBOARDING_FIRST_VALUE = "agora.onboarding.first_value";
export const METRIC_ONBOARDING_ACTIVATED = "agora.onboarding.activated";
// #1412 (ADR-0172): each step of the first run an Owner left, by step and whether it was done or skipped; never the
// workspace, the person or what they wrote.
export const METRIC_ONBOARDING_STEP_COUNT = "agora.onboarding.step.count";
export const ATTR_AGORA_ONBOARDING_STEP = "agora.onboarding.step";
export const ATTR_AGORA_ONBOARDING_STEP_OUTCOME = "agora.onboarding.step_outcome";

/**
 * #1413 (ADR-0173): the people who got a workspace at sign-up, by path: `new`, their own on the Trial, or `invite`, the
 * workspace that invited them. Never the address nor the person.
 */
export const METRIC_SIGNUP_COUNT = "agora.signup.count";
export const ATTR_AGORA_SIGNUP_PATH = "agora.signup.path";
/** #1413: the creations refused at sign-up, by reason, the code of the refusal. Never the address nor the person. */
export const METRIC_SIGNUP_REFUSAL_COUNT = "agora.signup.refusal.count";
export const ATTR_AGORA_SIGNUP_REFUSAL_REASON = "agora.signup.refusal_reason";

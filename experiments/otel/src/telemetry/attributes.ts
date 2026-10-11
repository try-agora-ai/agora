/**
 * Único lugar com nomes de atributos de span e de campos de log. Tudo o que pode mudar de nome
 * (convenções ainda instáveis do OpenTelemetry, atributos do interceptador do Temporal, o futuro
 * `gen_ai.*`) fica aqui, e o resto do código importa as constantes.
 *
 * A lista é de PERMITIDOS: um atributo que não está em `ALLOWED_SPAN_ATTRIBUTES` é removido antes
 * de sair do processo (veja `allowlist-exporter.ts`). Acrescentar um nome aqui é uma decisão de
 * privacidade, e pede revisão.
 */

// --- Do Ágora (prefixo `agora.`): só identificadores, contagens e estados. ---
export const ATTR_AGORA_REQUEST_ID = "agora.request.id";
export const ATTR_AGORA_WORKSPACE_ID = "agora.workspace.id";
export const ATTR_AGORA_ROOM_ID = "agora.room.id";
export const ATTR_AGORA_RUN_ID = "agora.run.id";
export const ATTR_AGORA_ACTOR_TYPE = "agora.actor.type";
export const ATTR_AGORA_ACTOR_ID = "agora.actor.id";

// --- HTTP (convenção estável). ---
export const ATTR_HTTP_REQUEST_METHOD = "http.request.method";
export const ATTR_HTTP_RESPONSE_STATUS_CODE = "http.response.status_code";
export const ATTR_HTTP_ROUTE = "http.route";
export const ATTR_ERROR_TYPE = "error.type";

// --- Temporal: nomes emitidos por @temporalio/interceptors-opentelemetry-v2 1.24.0. ---
// O pacote não segue um padrão único: o cliente e a activity usam `temporalWorkflowId` e
// `run_id`; o span do workflow despeja o `workflowInfo` inteiro (`workflowId`, `runId`, e também
// `memo`, `searchAttributes`, `lastResult`, `lastFailure`, que ficam de fora).
export const ATTR_TEMPORAL_WORKFLOW_ID = "temporalWorkflowId";
export const ATTR_TEMPORAL_RUN_ID = "run_id";
export const ATTR_TEMPORAL_ACTIVITY_ID = "temporalActivityId";
export const ATTR_TEMPORAL_INFO_WORKFLOW_ID = "workflowId";
export const ATTR_TEMPORAL_INFO_RUN_ID = "runId";
export const ATTR_TEMPORAL_INFO_WORKFLOW_TYPE = "workflowType";
export const ATTR_TEMPORAL_INFO_TASK_QUEUE = "taskQueue";
export const ATTR_TEMPORAL_INFO_ATTEMPT = "attempt";

/** Campos que o logger acrescenta para ligar a linha ao rastro. */
export const LOG_TRACE_ID = "trace_id";
export const LOG_SPAN_ID = "span_id";

export const ALLOWED_SPAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  ATTR_AGORA_REQUEST_ID,
  ATTR_AGORA_WORKSPACE_ID,
  ATTR_AGORA_ROOM_ID,
  ATTR_AGORA_RUN_ID,
  ATTR_AGORA_ACTOR_TYPE,
  ATTR_AGORA_ACTOR_ID,

  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_ERROR_TYPE,
  "url.scheme",
  // Destino de chamadas de saída e do banco: nome e porta do servidor, nunca caminho nem query.
  "server.address",
  "server.port",
  "network.protocol.name",
  "network.protocol.version",

  // Banco e Redis: o que foi feito, nunca o texto da consulta, os parâmetros ou as chaves.
  "db.system.name",
  "db.namespace",
  "db.operation.name",
  "db.collection.name",
  "db.response.status_code",

  ATTR_TEMPORAL_WORKFLOW_ID,
  ATTR_TEMPORAL_RUN_ID,
  ATTR_TEMPORAL_ACTIVITY_ID,
  ATTR_TEMPORAL_INFO_WORKFLOW_ID,
  ATTR_TEMPORAL_INFO_RUN_ID,
  ATTR_TEMPORAL_INFO_WORKFLOW_TYPE,
  ATTR_TEMPORAL_INFO_TASK_QUEUE,
  ATTR_TEMPORAL_INFO_ATTEMPT,
]);

/** Em eventos de exceção só o tipo passa: a mensagem e a pilha podem ecoar entrada de usuário. */
export const ALLOWED_EVENT_ATTRIBUTES: ReadonlySet<string> = new Set(["exception.type"]);

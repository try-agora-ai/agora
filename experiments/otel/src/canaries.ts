/**
 * Palavras-canário: cada uma é enviada por um canal em que o produto carregaria conteúdo de
 * usuário. A demonstração procura por elas em tudo o que foi exportado.
 */
export const CANARIES = {
  queryString: "canary-query-string",
  requestBody: "canary-request-body-and-sql-parameter",
  requestHeader: "canary-authorization-header",
  sqlLiteral: "canary-sql-inline-literal",
  errorMessage: "canary-echoed-in-error-message",
  outboundQuery: "canary-outbound-query-string",
  outboundBody: "canary-outbound-body-prompt",
} as const;

export const TASK_QUEUE = "otel-spike";

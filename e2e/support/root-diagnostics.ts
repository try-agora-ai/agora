import type { BrowserContext, Request, Response } from "@playwright/test";

const rootPath = /\/library\/connections\/[^/]+\/roots$/;
const failures = new WeakMap<BrowserContext, () => Promise<void>>();

export async function attachRootReadFailure(context: BrowserContext) {
  await failures.get(context)?.();
}
const logKeys = new Set([
  "time",
  "level",
  "msg",
  "requestId",
  "trace_id",
  "span_id",
  "root_trace_id",
  "method",
  "path",
  "status",
  "durationMs",
  "code",
  "errorName",
  "errorCode",
  "stack",
  "connectionId",
  "workspaceId",
  "readId",
  "roots",
]);
const safeLog = (line: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(line).filter(([key]) => logKeys.has(key)));
/** Titles and free-form problem text are content; retain only the state and the service's codes. */
export function safeRootBody(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return { unavailable: true };
  return Object.fromEntries(
    Object.entries(body).flatMap(([key, value]) => {
      if (key === "roots" && Array.isArray(value))
        return [[key, value.map((root) => ({ kind: root.kind, selected: root.selected }))]];
      if (["status", "code", "requestId", "reading", "readAt", "unavailable"].includes(key)) return [[key, value]];
      return [];
    }),
  );
}
const lines = (log: string): Record<string, unknown>[] =>
  log.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

/** Observes before OAuth returns: the first reading can finish before the selection helper starts. */
export function observeRootReads(
  context: BrowserContext,
  onFailure?: (observer: { report(api: string, connectors: string): Promise<unknown> }) => Promise<void>,
) {
  const started = new Set<Request>();
  const answered = new Set<Request>();
  const failed = new Set<Request>();
  context.on("request", (request) => {
    if (rootPath.test(new URL(request.url()).pathname)) started.add(request);
  });
  context.on("requestfailed", (request) => {
    failed.add(request);
  });
  const responses: Promise<{ status: number; requestId: string | null; body: unknown }>[] = [];
  const receive = (response: Response) => {
    if (!rootPath.test(new URL(response.url()).pathname)) return;
    answered.add(response.request());
    responses.push(
      (async () => ({
        status: response.status(),
        requestId: response.headers()["x-request-id"] ?? null,
        body: safeRootBody(await response.json().catch(() => ({ unavailable: true }))),
      }))(),
    );
  };
  context.on("response", receive);
  const observer = {
    async report(apiLog: string, connectorsLog: string) {
      const api = lines(apiLog);
      const readings = (await Promise.all(responses)).map((response) => ({
        ...response,
        traceId: api.find((line) => line.requestId === response.requestId)?.trace_id ?? null,
      }));
      const unfinished = [...started]
        .filter((request) => !answered.has(request))
        .map((request) => ({
          status: null,
          requestId: null,
          body: { unavailable: true },
          traceId: null,
          failure: failed.has(request) ? "request_failed" : "pending",
        }));
      const traces = new Set<unknown>(readings.map((response) => response.traceId).filter((id) => id !== null));
      for (const line of api)
        if (unfinished.length > 0 && line.path === "/library/connections/:connectionId/roots" && line.trace_id)
          traces.add(line.trace_id);
      const connectors = lines(connectorsLog);
      const connections = new Set([...started].map((request) => new URL(request.url()).pathname.split("/").at(-2)));
      // Roots are read by Temporal after the HTTP response: join that work by Connection, then by read id.
      const reads = new Set(
        connectors
          .filter((line) => connections.has(String(line.connectionId)))
          .map((line) => line.readId)
          .filter(Boolean),
      );
      return {
        responses: [...readings, ...unfinished],
        api: api.filter((line) => traces.has(line.trace_id)).map(safeLog),
        connectors: connectors
          .filter(
            (line) =>
              traces.has(line.root_trace_id) || connections.has(String(line.connectionId)) || reads.has(line.readId),
          )
          .map(safeLog),
      };
    },
  };
  if (onFailure) failures.set(context, () => onFailure(observer));
  return observer;
}

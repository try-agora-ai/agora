import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterEach, expect, it } from "vitest";
import { createHttpCoreClient } from "./http-core-client.ts";

// #332: the Core's internal API, as the Connectors call it, carries the caller's trace to the Core.

const TOKEN = "test-token-of-the-connectors-0000000000";
const WORKSPACE = "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const SOURCE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";

const answers: Record<string, unknown> = {
  "/v1/documents": {
    document_id: "page",
    chunk_count: 0,
    reused_chunks: 0,
    embedded_chunks: 0,
    text_bytes: 0,
    truncated: false,
  },
  "/v1/documents/remove": { removed: true },
  "/v1/extract?kind=csv": { sections: [], text_bytes: 0, truncated: false },
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** The Core faked at the network edge: it answers each known path with success and keeps the headers it received. */
async function fakeCore() {
  const received: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      received.push({ url: request.url ?? "", headers: request.headers });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(answers[request.url ?? ""] ?? {}));
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake Core is not listening on a port");
  return { url: `http://127.0.0.1:${address.port}`, received };
}

// fails if: an indexing, a removal or an extraction leaves for the Core without the caller's trace headers, so its
// spans open in a trace of their own instead of under the Connectors' activity
it("sends with every call the trace headers the caller gives, beside the Connectors' token", async () => {
  const core = await fakeCore();
  const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  const client = createHttpCoreClient({
    url: core.url,
    token: TOKEN,
    timeoutMs: 10_000,
    traceHeaders: () => ({ traceparent }),
  });

  const upserted = await client.upsertDocument({
    workspace_id: WORKSPACE,
    data_source_id: SOURCE,
    document_id: "page",
    kind: "page",
    parents: ["page"],
    sections: [],
    title: "Page",
    updated_at_ms: 0,
  });
  const removed = await client.removeDocument({ workspace_id: WORKSPACE, data_source_id: SOURCE, document_id: "page" });
  const extracted = await client.extractText("csv", new TextEncoder().encode("name\n"));

  expect([upserted.ok, removed.ok, extracted.ok]).toEqual([true, true, true]);
  expect(
    core.received.map((request) => [request.url, request.headers.traceparent, request.headers.authorization]),
  ).toEqual([
    ["/v1/documents", traceparent, `Bearer ${TOKEN}`],
    ["/v1/documents/remove", traceparent, `Bearer ${TOKEN}`],
    ["/v1/extract?kind=csv", traceparent, `Bearer ${TOKEN}`],
  ]);
});

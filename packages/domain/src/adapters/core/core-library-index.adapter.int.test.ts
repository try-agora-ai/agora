import { createServer, type IncomingMessage } from "node:http";
import { afterEach, expect, it } from "vitest";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";
import { createCoreLibraryIndex } from "./core-library-index.ts";

const TOKEN = "test-token-of-the-api-service-0000000000";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const SOURCE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";

type Received = { url: string; headers: IncomingMessage["headers"]; body: unknown };

/** The Core faked at the network edge: answers each path with its status and body, and keeps what it received. */
async function fakeCore(routes: Record<string, { status: number; body: unknown }>) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body: JSON.parse(raw) });
      const route = routes[req.url ?? ""] ?? { status: 404, body: { code: "not_found" } };
      res.writeHead(route.status, { "content-type": "application/json" });
      res.end(JSON.stringify(route.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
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

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Problem", status, code, detail: "a detail that stays out of our errors" },
});

// fails if: the request leaves out the token or the prefixed workspace, or the answer keeps the Core's prefixes
it("lists the data sources of the workspace with the caller's token, in the ids of the domain", async () => {
  const core = await fakeCore({
    "/v1/data-sources/list": {
      status: 200,
      body: {
        data_sources: [
          { data_source_id: `datasource_${SOURCE}`, external_id: "conn-1", name: "Drive", kind: "google_drive" },
        ],
      },
    },
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  expect(await index.listDataSources(WORKSPACE)).toEqual([{ id: SOURCE, name: "Drive", kind: "google_drive" }]);
  expect(core.received.map((request) => [request.url, request.headers.authorization, request.body])).toEqual([
    ["/v1/data-sources/list", `Bearer ${TOKEN}`, { workspace_id: `workspace_${WORKSPACE}` }],
  ]);
});

// fails if: a CORE_URL ending in a slash, which the configuration accepts, makes paths like //v1/… the Core does not know
it("reaches the same paths when the Core's address ends in a slash", async () => {
  const core = await fakeCore({ "/v1/data-sources/list": { status: 200, body: { data_sources: [] } } });
  const index = createCoreLibraryIndex({ url: `${core.url}/`, token: TOKEN });

  const listed = await index.listDataSources(WORKSPACE).catch((error: unknown) => String(error));

  expect({ listed, paths: core.received.map((request) => request.url) }).toEqual({
    listed: [],
    paths: ["/v1/data-sources/list"],
  });
});

// fails if: the parent or the cursor is not sent, or a page or a found node loses a field
it("lists the children of a node by page and finds nodes by id", async () => {
  const node = { node_id: "folder-sales", title: "Sales", kind: "folder", has_children: true };
  const core = await fakeCore({
    "/v1/nodes": { status: 200, body: { nodes: [node], next_cursor: "next" } },
    "/v1/nodes/find": { status: 200, body: { nodes: [node] } },
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const page = await index.listNodes(WORKSPACE, SOURCE, { parentId: "root", cursor: "c1" });
  const found = await index.findNodes(WORKSPACE, SOURCE, ["folder-sales", "unknown"]);

  const indexed = { id: "folder-sales", title: "Sales", kind: "folder", hasChildren: true };
  expect(page).toEqual({ nodes: [indexed], nextCursor: "next" });
  expect(found).toEqual([indexed]);
  expect(core.received.map((request) => request.body)).toEqual([
    { workspace_id: `workspace_${WORKSPACE}`, data_source_id: `datasource_${SOURCE}`, parent_id: "root", cursor: "c1" },
    {
      workspace_id: `workspace_${WORKSPACE}`,
      data_source_id: `datasource_${SOURCE}`,
      node_ids: ["folder-sales", "unknown"],
    },
  ]);
});

// fails if: a data source the Core does not have in the workspace becomes an error instead of `undefined`
it("answers undefined for a data source the Core does not have in the workspace", async () => {
  const core = await fakeCore({
    "/v1/nodes": problem(404, "data_source_not_found"),
    "/v1/nodes/find": problem(404, "data_source_not_found"),
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  expect(await index.listNodes(WORKSPACE, SOURCE, {})).toBeUndefined();
  expect(await index.findNodes(WORKSPACE, SOURCE, ["a"])).toBeUndefined();
});

// fails if: a failure of the Core resolves, or its detail (which may quote a title) becomes our error's message
it("rejects with the status and the code when the Core fails, without its detail", async () => {
  const core = await fakeCore({ "/v1/data-sources/list": problem(500, "internal") });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const failure = await index.listDataSources(WORKSPACE).catch((error: unknown) => error);

  expect(failure instanceof Error && failure.message).toBe("The Core answered 500 internal");
});

// fails if: an API without the Core configured fails at start instead of on the first use, or answers as if empty
it("without the Core configured, every call rejects", async () => {
  const index = createCoreLibraryIndex(undefined);

  const failure = await index.listDataSources(WORKSPACE).catch((error: unknown) => error);

  expect(failure instanceof Error && failure.message).toBe(
    "The Core is not configured: set CORE_URL and CORE_API_TOKEN",
  );
});

/** An address where nothing listens: a port taken and let go. */
async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${address.port}`;
}

// fails if: a Core that is down, unreachable or not configured reads as a bug of the API rather than the Core being
// unavailable, which the API answers as such (#652)
it("a Core that is not configured, unreachable or answers 503 rejects as the Core unavailable", async () => {
  const core = await fakeCore({ "/v1/data-sources/list": problem(503, "unavailable") });
  const indexes = [
    createCoreLibraryIndex(undefined),
    createCoreLibraryIndex({ url: await closedPort(), token: TOKEN }),
    createCoreLibraryIndex({ url: core.url, token: TOKEN }),
  ];

  const failures = await Promise.all(
    indexes.map((index) => index.listDataSources(WORKSPACE).catch((error: unknown) => error)),
  );

  expect(failures.map((failure) => failure instanceof ServiceUnavailableError && failure.service)).toEqual([
    "core",
    "core",
    "core",
  ]);
});

// fails if: the data source of a Connection is not asked for by the Connection's id, of kind `upload`, or the answer
// keeps the Core's prefix (#246)
it("creates the data source of a Connection by its id, and returns the Core's id in the domain's form", async () => {
  const core = await fakeCore({
    "/v1/data-sources": {
      status: 200,
      body: {
        data_source_id: `datasource_${SOURCE}`,
        external_id: "connection_0199e5c2-0000-7000-8000-0000000000c1",
        name: "Files",
        kind: "upload",
        created: false,
      },
    },
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const created = await index.ensureDataSource(WORKSPACE, {
    connectionId: "connection_0199e5c2-0000-7000-8000-0000000000c1",
    name: "Files",
    kind: "upload",
  });

  expect(created).toBe(SOURCE);
  expect(core.received.map((request) => [request.url, request.headers.authorization, request.body])).toEqual([
    [
      "/v1/data-sources",
      `Bearer ${TOKEN}`,
      {
        workspace_id: `workspace_${WORKSPACE}`,
        external_id: "connection_0199e5c2-0000-7000-8000-0000000000c1",
        name: "Files",
        kind: "upload",
      },
    ],
  ]);
});

// fails if: the search does not send the filter of the slices, in the Core's prefixed ids, or the chunks come back
// with the Core's prefixes (#250), or without the ids their document descends from (#307)
it("searches with the filter of the slices and returns the chunks in the ids of the domain", async () => {
  const core = await fakeCore({
    "/v1/search": {
      status: 200,
      body: {
        chunks: [
          {
            text: "We ship on Friday.",
            score: 0.9,
            document_id: "page-launch-plan",
            data_source_id: `datasource_${SOURCE}`,
            title: "Launch plan",
            source_url: "https://www.notion.so/acme/launch-plan",
            source_kind: "notion",
            chunk_offset: 0,
            updated_at_ms: 1_760_000_000_000,
            path: ["Product", "Launch"],
            parents: ["page-launch-plan", "page-launch", "page-product"],
          },
        ],
      },
    },
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const hits = await index.search(WORKSPACE, {
    query: "when do we ship",
    topK: 8,
    slices: [{ dataSourceId: SOURCE }, { dataSourceId: SOURCE, nodeIds: ["page-launch"] }],
  });

  expect(hits).toEqual([
    {
      text: "We ship on Friday.",
      documentId: "page-launch-plan",
      dataSourceId: SOURCE,
      title: "Launch plan",
      sourceUrl: "https://www.notion.so/acme/launch-plan",
      sourceKind: "notion",
      updatedAt: new Date("2025-10-09T08:53:20.000Z"),
      path: ["Product", "Launch"],
      parents: ["page-launch-plan", "page-launch", "page-product"],
    },
  ]);
  expect(core.received.map((request) => [request.url, request.body])).toEqual([
    [
      "/v1/search",
      {
        query: "when do we ship",
        top_k: 8,
        filter: {
          workspace_id: `workspace_${WORKSPACE}`,
          slices: [
            { data_source_id: `datasource_${SOURCE}` },
            { data_source_id: `datasource_${SOURCE}`, descends_from: ["page-launch"] },
          ],
        },
      },
    ],
  ]);
});

// fails if: the cut by time is left out of the Core's filter, so the Core returns what the agent asked to leave out (#319)
it("a search cut by time sends the cut inside the Core's filter", async () => {
  const core = await fakeCore({ "/v1/search": { status: 200, body: { chunks: [] } } });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  await index.search(WORKSPACE, {
    query: "when do we ship",
    topK: 8,
    slices: [{ dataSourceId: SOURCE }],
    updatedAfter: new Date("2026-10-16T12:00:00.000Z"),
  });

  expect(core.received.map((request) => request.body)).toEqual([
    {
      query: "when do we ship",
      top_k: 8,
      filter: {
        workspace_id: `workspace_${WORKSPACE}`,
        slices: [{ data_source_id: `datasource_${SOURCE}` }],
        updated_after_ms: 1_792_152_000_000,
      },
    },
  ]);
});

// fails if: a refusal of the search comes back as no chunks, or with the Core's detail, which may quote the query
it("a refused search fails with the status and the code, never the Core's detail", async () => {
  const core = await fakeCore({ "/v1/search": problem(400, "filter_empty") });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const failure = await index
    .search(WORKSPACE, { query: "when do we ship", topK: 8, slices: [{ dataSourceId: SOURCE }] })
    .catch((error: unknown) => String(error));

  expect(failure).toBe("CoreError: The Core answered 400 filter_empty");
});

// fails if: a call to the Core leaves without the trace headers of the caller, so its spans open in a trace of their
// own instead of under the run's tool (#332)
it("sends with every call the trace headers the caller gives at that moment", async () => {
  const core = await fakeCore({
    "/v1/data-sources/list": { status: 200, body: { data_sources: [] } },
    "/v1/search": { status: 200, body: { chunks: [] } },
  });
  let traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  const index = createCoreLibraryIndex({
    url: core.url,
    token: TOKEN,
    traceHeaders: () => ({ traceparent, baggage: "agora.run.id=run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" }),
  });

  await index.listDataSources(WORKSPACE);
  traceparent = "00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01";
  await index.search(WORKSPACE, { query: "plan", topK: 5, slices: [{ dataSourceId: SOURCE }] });

  expect(core.received.map((request) => [request.url, request.headers.traceparent, request.headers.baggage])).toEqual([
    [
      "/v1/data-sources/list",
      "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
      "agora.run.id=run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
    ],
    [
      "/v1/search",
      "00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01",
      "agora.run.id=run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
    ],
  ]);
});

// fails if: #1319's storage sums are asked without the token, the prefixed workspace or the selections, or keep the
// Core's prefixes
it("reads the storage of the workspace's data sources and of each selection, in the ids of the domain", async () => {
  const core = await fakeCore({
    "/v1/storage": {
      status: 200,
      body: {
        data_sources: [{ data_source_id: `datasource_${SOURCE}`, documents: 2, text_bytes: 900, chunks: 5 }],
        selections: [{ selection_id: "c1", documents: 1, text_bytes: 300, chunks: 2 }],
      },
    },
  });
  const index = createCoreLibraryIndex({ url: core.url, token: TOKEN });

  const usage = await index.storageUsage(WORKSPACE, [{ id: "c1", dataSourceId: SOURCE, nodeIds: ["page-1"] }]);

  expect(usage).toEqual({
    dataSources: [{ dataSourceId: SOURCE, documents: 2, textBytes: 900, chunks: 5 }],
    selections: [{ id: "c1", documents: 1, textBytes: 300, chunks: 2 }],
  });
  expect(core.received.map((request) => [request.url, request.headers.authorization, request.body])).toEqual([
    [
      "/v1/storage",
      `Bearer ${TOKEN}`,
      {
        workspace_id: `workspace_${WORKSPACE}`,
        selections: [{ selection_id: "c1", data_source_id: `datasource_${SOURCE}`, node_ids: ["page-1"] }],
      },
    ],
  ]);
});

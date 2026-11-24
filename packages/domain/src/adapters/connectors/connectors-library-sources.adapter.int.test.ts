import { createServer } from "node:http";
import { ConnectorsContract } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import { ServiceUnavailableError } from "../../ports/service-unavailable.ts";
import { createConnectorsLibrarySources } from "./connectors-library-sources.ts";

const TOKEN = "test-token-the-api-uses-on-connectors-00";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const CONNECTION = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const SOURCE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";
const FILE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const ANA = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";

type Received = {
  method: string;
  url: string;
  authorization: string | undefined;
  form: FormData | undefined;
  json?: unknown;
};

const storedFile = {
  file_id: `file_${FILE}`,
  name: "Plan.md",
  kind: "md",
  size_bytes: 14,
  status: "truncated",
  text_bytes: 9,
  failure_code: null,
  created_at: "2026-10-19T12:00:00.000Z",
  uploaded_by: `user_${ANA}`,
};

/** The Connectors faked at the network edge: answers each path with its status and body, and keeps what it received. */
async function fakeConnectors(routes: Record<string, { status: number; body: unknown }>) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const type = req.headers["content-type"];
      const form = type?.startsWith("multipart/form-data")
        ? await new Response(Buffer.concat(chunks), { headers: { "content-type": type } }).formData()
        : undefined;
      const json = type?.startsWith("application/json")
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : undefined;
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization,
        form,
        ...(json === undefined ? {} : { json }),
      });
      const route = routes[`${req.method} ${(req.url ?? "").split("?")[0]}`] ?? {
        status: 404,
        body: { code: "not_found" },
      };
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
  if (address === null || typeof address === "string")
    throw new Error("the fake Connectors are not listening on a port");
  return { url: `http://127.0.0.1:${address.port}`, received };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

// fails if: the file leaves without the token, without metadata the Connectors accept (who sent it included, #298), or
// with other bytes; or the answer keeps the Connectors' prefixes
it("sends the file and its metadata in the Connectors' form, and returns the stored file in the domain's ids", async () => {
  const connectors = await fakeConnectors({ "POST /v1/files": { status: 202, body: storedFile } });
  const sources = createConnectorsLibrarySources({ url: `${connectors.url}/`, token: TOKEN });

  const stored = await sources.storeFile({
    workspaceId: WORKSPACE,
    connectionId: CONNECTION,
    dataSourceId: SOURCE,
    name: "Plan.md",
    kind: "md",
    content: new TextEncoder().encode("# Plan\nFriday."),
    uploadedBy: ANA,
  });

  expect(stored).toEqual({
    id: FILE,
    name: "Plan.md",
    kind: "md",
    sizeBytes: 14,
    status: "truncated",
    textBytes: 9,
    failureCode: null,
    uploadedBy: ANA,
    createdAt: new Date("2026-10-19T12:00:00.000Z"),
  });
  const [request] = connectors.received;
  const metadata = ConnectorsContract.FileMetadata.parse(JSON.parse(String(request?.form?.get("metadata"))));
  const file = request?.form?.get("file");
  expect({
    url: request?.url,
    authorization: request?.authorization,
    metadata,
    text: file instanceof File ? await file.text() : undefined,
  }).toEqual({
    url: "/v1/files",
    authorization: `Bearer ${TOKEN}`,
    metadata: {
      workspace_id: `workspace_${WORKSPACE}`,
      connection_id: `connection_${CONNECTION}`,
      data_source_id: `datasource_${SOURCE}`,
      name: "Plan.md",
      kind: "md",
      uploaded_by: `user_${ANA}`,
    },
    text: "# Plan\nFriday.",
  });
});

// fails if: the list is asked for another workspace or Connection, or comes back in the Connectors' ids; or a lookup
// by ids (#298) does not name them
it("lists the files of the Connection in its workspace, in the domain's ids, all or only some by id", async () => {
  const connectors = await fakeConnectors({ "GET /v1/files": { status: 200, body: { files: [storedFile] } } });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  const files = await sources.listFiles(WORKSPACE, CONNECTION);
  await sources.listFiles(WORKSPACE, CONNECTION, [FILE, "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2"]);

  expect(files.map((file) => [file.id, file.status, file.uploadedBy])).toEqual([[FILE, "truncated", ANA]]);
  const query = `workspace_id=workspace_${WORKSPACE}&connection_id=connection_${CONNECTION}`;
  expect(connectors.received.map((request) => [request.method, request.url, request.authorization])).toEqual([
    ["GET", `/v1/files?${query}`, `Bearer ${TOKEN}`],
    ["GET", `/v1/files?${query}&file_ids=file_${FILE}%2Cfile_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2`, `Bearer ${TOKEN}`],
  ]);
});

// fails if: a refusal of the Connectors passes as a stored file, or its error carries the file's name (ADR-0014)
it("rejects when the Connectors refuse, with the status and code and without the file's name", async () => {
  const connectors = await fakeConnectors({
    "POST /v1/files": {
      status: 400,
      body: { type: "about:blank", title: "Invalid file", status: 400, code: "invalid_request" },
    },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  const refused = await sources
    .storeFile({
      workspaceId: WORKSPACE,
      connectionId: CONNECTION,
      dataSourceId: SOURCE,
      name: "Canary.md",
      kind: "md",
      content: new Uint8Array([1]),
      uploadedBy: ANA,
    })
    .then(
      () => "stored",
      (error: unknown) => String(error),
    );

  expect(refused).toBe("ConnectorsError: The Connectors answered 400 invalid_request");
});

// fails if: the API without the Connectors' address sends files anywhere instead of failing
it("rejects every call when the Connectors are not configured", async () => {
  const sources = createConnectorsLibrarySources(undefined);

  const listed = await sources.listFiles(WORKSPACE, CONNECTION).catch((error: unknown) => String(error));

  expect(listed).toBe(
    "ServiceUnavailableError: The Connectors are not configured: set CONNECTORS_URL and CONNECTORS_API_TOKEN",
  );
});

// fails if: Connectors that are down or unreachable read as a bug of the API rather than the Connectors being
// unavailable, which the API answers as such (#652)
it("Connectors that are unreachable or answer 503 reject a file as the Connectors unavailable", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const down = await fakeConnectors({
    "POST /v1/files": { status: 503, body: { type: "about:blank", title: "Down", status: 503, code: "unavailable" } },
  });
  const file = {
    workspaceId: WORKSPACE,
    connectionId: CONNECTION,
    dataSourceId: SOURCE,
    name: "Canary.md",
    kind: "md" as const,
    content: new Uint8Array([1]),
    uploadedBy: ANA,
  };

  const failures = await Promise.all(
    [`http://127.0.0.1:${address.port}`, down.url].map((url) =>
      createConnectorsLibrarySources({ url, token: TOKEN })
        .storeFile(file)
        .catch((error: unknown) => error),
    ),
  );

  expect(failures.map((failure) => failure instanceof ServiceUnavailableError && failure.service)).toEqual([
    "connectors",
    "connectors",
  ]);
});

const ROOT = "notion-0f3c1e2a-1111-4c1a-9a1e-000000000001";
const CREDENTIAL = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const syncing = {
  connection_state: "authorized",
  reconnect_reason: null,
  status: "syncing",
  selection: [ROOT],
  documents: 2,
  truncated: 1,
  failed: 0,
  skipped: { unsupported_type: 1, too_large: 2 },
  started_at: "2026-10-19T12:00:00.000Z",
  finished_at: null,
  error_code: null,
  needs_reconnecting_since: null,
  delayed_code: null,
  delayed_since: null,
};

// fails if: the connector is asked for without the token, or with ids out of the Connectors' form (#251)
it("creates the connector of a Connection with its data source and credential, in the Connectors' form", async () => {
  const connectors = await fakeConnectors({ "PUT /v1/connectors": { status: 200, body: { status: "ready" } } });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  await sources.ensureConnector({
    workspaceId: WORKSPACE,
    connectionId: CONNECTION,
    provider: "notion",
    dataSourceId: SOURCE,
    credentialId: CREDENTIAL,
  });

  expect(
    connectors.received.map(({ method, url, authorization, json }) => ({ method, url, authorization, json })),
  ).toEqual([
    {
      method: "PUT",
      url: "/v1/connectors",
      authorization: `Bearer ${TOKEN}`,
      json: {
        workspace_id: `workspace_${WORKSPACE}`,
        connection_id: `connection_${CONNECTION}`,
        provider: "notion",
        data_source_id: `datasource_${SOURCE}`,
        credential_id: `credential_${CREDENTIAL}`,
      },
    },
  ]);
});

// fails if: the roots, their refresh (#318), the selection or the sync come back in the Connectors' form, or a refusal
// is not told apart
it("lists and refreshes the roots, selects and reads the sync in the domain's form, and tells apart the source down and a root not found", async () => {
  const root = { node_id: ROOT, kind: "page", title: "Handbook", selected: true };
  const readAt = "2026-10-23T09:00:00.000Z";
  const connectors = await fakeConnectors({
    "GET /v1/connectors/roots": { status: 200, body: { roots: [root], read_at: readAt, reading: false } },
    "POST /v1/connectors/roots/refresh": { status: 202, body: { roots: [root], read_at: readAt, reading: true } },
    "PUT /v1/connectors/selection": { status: 202, body: syncing },
    "GET /v1/connectors/sync": { status: 200, body: syncing },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  const state = {
    connectionState: "authorized",
    reconnectReason: null,
    status: "syncing",
    selection: [ROOT],
    documents: 2,
    truncated: 1,
    failed: 0,
    skipped: { unsupportedType: 1, tooLarge: 2 },
    startedAt: new Date("2026-10-19T12:00:00.000Z"),
    finishedAt: null,
    errorCode: null,
    needsReconnectingSince: null,
    delayedCode: null,
    delayedSince: null,
  };
  const roots = [{ id: ROOT, kind: "page", title: "Handbook", selected: true }];
  expect(await sources.listRoots(WORKSPACE, CONNECTION)).toEqual({
    ok: true,
    value: { roots, readAt: new Date(readAt), reading: false },
  });
  expect(await sources.refreshRoots(WORKSPACE, CONNECTION)).toEqual({
    ok: true,
    value: { roots, readAt: new Date(readAt), reading: true },
  });
  expect(await sources.selectRoots(WORKSPACE, CONNECTION, [ROOT])).toEqual({ ok: true, value: state });
  expect(await sources.readSync(WORKSPACE, CONNECTION)).toEqual(state);
  const query = `workspace_id=workspace_${WORKSPACE}&connection_id=connection_${CONNECTION}`;
  expect(connectors.received.map(({ method, url, json }) => ({ method, url, json }))).toEqual([
    { method: "GET", url: `/v1/connectors/roots?${query}` },
    {
      method: "POST",
      url: "/v1/connectors/roots/refresh",
      json: { workspace_id: `workspace_${WORKSPACE}`, connection_id: `connection_${CONNECTION}` },
    },
    {
      method: "PUT",
      url: "/v1/connectors/selection",
      json: { workspace_id: `workspace_${WORKSPACE}`, connection_id: `connection_${CONNECTION}`, root_ids: [ROOT] },
    },
    { method: "GET", url: `/v1/connectors/sync?${query}` },
  ]);

  const refusing = await fakeConnectors({
    "GET /v1/connectors/roots": { status: 503, body: { code: "source_unavailable" } },
    "POST /v1/connectors/roots/refresh": { status: 503, body: { code: "source_unavailable" } },
    "PUT /v1/connectors/selection": { status: 422, body: { code: "root_not_found" } },
    "GET /v1/connectors/sync": { status: 404, body: { code: "not_found" } },
  });
  const refused = createConnectorsLibrarySources({ url: refusing.url, token: TOKEN });
  expect(await refused.listRoots(WORKSPACE, CONNECTION)).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(await refused.refreshRoots(WORKSPACE, CONNECTION)).toEqual({
    ok: false,
    error: { code: "source_unavailable" },
  });
  expect(await refused.selectRoots(WORKSPACE, CONNECTION, [ROOT])).toEqual({
    ok: false,
    error: { code: "root_not_found" },
  });
  expect(await refused.readSync(WORKSPACE, CONNECTION)).toBeUndefined();
});

// fails if: the address of a file is not asked by its prefixed id in its workspace with the token, or a file the
// Connectors do not have is a failure instead of none, or another refusal passes for none (#250)
it("asks a file's address by its id in its workspace, and a file the Connectors do not have is none", async () => {
  const connectors = await fakeConnectors({
    [`GET /v1/files/file_${FILE}/url`]: {
      status: 200,
      body: { url: "https://bucket.example/files/plan?X-Amz-Signature=abc", expires_at: "2026-10-19T12:05:00.000Z" },
    },
    "GET /v1/files/file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f9/url": { status: 500, body: { code: "internal" } },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(await sources.fileUrl(WORKSPACE, FILE)).toBe("https://bucket.example/files/plan?X-Amz-Signature=abc");
  expect(await sources.fileUrl(WORKSPACE, "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f8")).toBeUndefined();
  await expect(sources.fileUrl(WORKSPACE, "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f9")).rejects.toThrow(
    "The Connectors answered 500 internal",
  );
  expect(connectors.received[0]).toMatchObject({
    method: "GET",
    url: `/v1/files/file_${FILE}/url?workspace_id=workspace_${WORKSPACE}`,
    authorization: `Bearer ${TOKEN}`,
  });
});

// fails if: a sync the Connectors say is delayed (#317) is read as one nothing delays, or without since when
it("reads a delayed sync with the code and since when", async () => {
  const connectors = await fakeConnectors({
    "GET /v1/connectors/sync": {
      status: 200,
      body: { ...syncing, delayed_code: "notion_unavailable", delayed_since: "2026-10-24T10:00:00.000Z" },
    },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(await sources.readSync(WORKSPACE, CONNECTION)).toMatchObject({
    status: "syncing",
    delayedCode: "notion_unavailable",
    delayedSince: new Date("2026-10-24T10:00:00.000Z"),
  });
});

// fails if: the reconnection does not reach the Connectors with the token and the Connection in their form, a
// connector that needs reconnecting is read as authorized, or the Connectors down or refusing pass for resumed (#255)
it("tells the Connectors a Connection was reconnected, reads one that needs it, and the Connectors down are unavailable", async () => {
  const connectors = await fakeConnectors({
    "POST /v1/connectors/reconnected": { status: 204, body: null },
    "GET /v1/connectors/sync": {
      status: 200,
      body: {
        ...syncing,
        connection_state: "needs_reconnecting",
        reconnect_reason: "provider_unauthorized",
        needs_reconnecting_since: "2026-10-16T11:02:00.000Z",
      },
    },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(await sources.reconnected(WORKSPACE, CONNECTION, true)).toEqual({ ok: true, value: undefined });
  expect(await sources.readSync(WORKSPACE, CONNECTION)).toMatchObject({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
    needsReconnectingSince: new Date("2026-10-16T11:02:00.000Z"),
  });
  expect(connectors.received[0]).toEqual({
    method: "POST",
    url: "/v1/connectors/reconnected",
    authorization: `Bearer ${TOKEN}`,
    form: undefined,
    json: { workspace_id: `workspace_${WORKSPACE}`, connection_id: `connection_${CONNECTION}`, account_changed: true },
  });

  const failing = await fakeConnectors({
    "POST /v1/connectors/reconnected": { status: 500, body: { code: "internal" } },
  });
  const closed = await fakeConnectors({});
  await closers.splice(-1)[0]?.();
  const nowhere = createConnectorsLibrarySources({ url: closed.url, token: TOKEN });
  expect(
    await createConnectorsLibrarySources({ url: failing.url, token: TOKEN }).reconnected(WORKSPACE, CONNECTION, false),
  ).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(await nowhere.reconnected(WORKSPACE, CONNECTION, false)).toEqual({
    ok: false,
    error: { code: "source_unavailable" },
  });
});

// fails if: a page of the cut or skipped documents is asked for another workspace, Connection or list, comes back in the
// Connectors' form, or a Connection without a connector is a failure instead of none (#298)
it("reads a page of the cut or skipped documents of a Connection, and a Connection without a connector has none", async () => {
  const skipped = {
    node_id: "gdrive-1TeamPhoto",
    kind: "file",
    parent_id: "gdrive-1Handbook",
    name: "team.png",
    reason: "unsupported_type",
  };
  const after = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
  const connectors = await fakeConnectors({
    "GET /v1/connectors/documents": { status: 200, body: { documents: [skipped], next_cursor: after } },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });
  const missing = await fakeConnectors({
    "GET /v1/connectors/documents": { status: 404, body: { code: "not_found" } },
  });

  const page = await sources.listDocuments(WORKSPACE, CONNECTION, { list: "skipped", after, limit: 20 });
  const none = await createConnectorsLibrarySources({ url: missing.url, token: TOKEN }).listDocuments(
    WORKSPACE,
    CONNECTION,
    { list: "cut", limit: 50 },
  );

  expect(page).toEqual({
    documents: [
      {
        id: "gdrive-1TeamPhoto",
        kind: "file",
        parentId: "gdrive-1Handbook",
        name: "team.png",
        reason: "unsupported_type",
      },
    ],
    nextCursor: after,
  });
  expect(none).toBeUndefined();
  expect(connectors.received.map(({ method, url }) => [method, url])).toEqual([
    [
      "GET",
      `/v1/connectors/documents?workspace_id=workspace_${WORKSPACE}&connection_id=connection_${CONNECTION}&list=skipped&limit=20&after=${after}`,
    ],
  ]);
});

// fails if: what is under a node is asked without its kind, comes back in the Connectors' form, or the source down and
// a node not seen are not told apart (#298)
it("reads what is under a node of the source, and tells apart the source down and a node not seen", async () => {
  const connectors = await fakeConnectors({
    "GET /v1/connectors/children": {
      status: 200,
      body: {
        children: [
          { node_id: "notion-database-1a2b3c4d-00d1-4000-8000-0000000000d1", kind: "database", title: "Tasks" },
        ],
      },
    },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });
  const down = await fakeConnectors({
    "GET /v1/connectors/children": { status: 503, body: { code: "source_unavailable" } },
  });
  const unseen = await fakeConnectors({ "GET /v1/connectors/children": { status: 404, body: { code: "not_found" } } });

  const node = { id: ROOT, kind: "page" as const };
  expect(await sources.listChildren(WORKSPACE, CONNECTION, node)).toEqual({
    ok: true,
    value: [{ id: "notion-database-1a2b3c4d-00d1-4000-8000-0000000000d1", kind: "database", title: "Tasks" }],
  });
  expect(
    await createConnectorsLibrarySources({ url: down.url, token: TOKEN }).listChildren(WORKSPACE, CONNECTION, node),
  ).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(
    await createConnectorsLibrarySources({ url: unseen.url, token: TOKEN }).listChildren(WORKSPACE, CONNECTION, node),
  ).toEqual({ ok: false, error: { code: "node_not_found" } });
  expect(connectors.received.map(({ url }) => url)).toEqual([
    `/v1/connectors/children?workspace_id=workspace_${WORKSPACE}&connection_id=connection_${CONNECTION}&node_id=${ROOT}&kind=page`,
  ]);
});

// fails if: a removal goes without the token or out of the Connectors' form, a file another workspace has is not told
// apart, or the Connectors down end in an error instead of `source_unavailable` (#316)
it("asks the Connectors to remove a Connection or a file, and tells apart a file not found and the Connectors down", async () => {
  const connectors = await fakeConnectors({
    "POST /v1/connections/remove": { status: 200, body: { removed: true } },
    [`POST /v1/files/file_${FILE}/remove`]: { status: 200, body: { removed: false } },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(
    await sources.removeConnection({ workspaceId: WORKSPACE, connectionId: CONNECTION, dataSourceId: SOURCE }),
  ).toEqual({ ok: true, value: undefined });
  expect(await sources.removeFile(WORKSPACE, FILE)).toEqual({ ok: true, value: undefined });
  expect(connectors.received).toEqual([
    {
      method: "POST",
      url: "/v1/connections/remove",
      authorization: `Bearer ${TOKEN}`,
      form: undefined,
      json: {
        workspace_id: `workspace_${WORKSPACE}`,
        connection_id: `connection_${CONNECTION}`,
        data_source_id: `datasource_${SOURCE}`,
      },
    },
    {
      method: "POST",
      url: `/v1/files/file_${FILE}/remove`,
      authorization: `Bearer ${TOKEN}`,
      form: undefined,
      json: { workspace_id: `workspace_${WORKSPACE}` },
    },
  ]);

  const unknown = await fakeConnectors({});
  expect(await createConnectorsLibrarySources({ url: unknown.url, token: TOKEN }).removeFile(WORKSPACE, FILE)).toEqual({
    ok: false,
    error: { code: "file_not_found" },
  });
  const down = await fakeConnectors({
    "POST /v1/connections/remove": { status: 503, body: { code: "unavailable" } },
    [`POST /v1/files/file_${FILE}/remove`]: { status: 503, body: { code: "unavailable" } },
  });
  const downSources = createConnectorsLibrarySources({ url: down.url, token: TOKEN });
  expect(
    await downSources.removeConnection({ workspaceId: WORKSPACE, connectionId: CONNECTION, dataSourceId: SOURCE }),
  ).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(await downSources.removeFile(WORKSPACE, FILE)).toEqual({ ok: false, error: { code: "source_unavailable" } });
  const closed = await fakeConnectors({});
  await closers.splice(-1)[0]?.();
  const nowhere = createConnectorsLibrarySources({ url: closed.url, token: TOKEN });
  expect(await nowhere.removeFile(WORKSPACE, FILE)).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(
    await nowhere.removeConnection({ workspaceId: WORKSPACE, connectionId: CONNECTION, dataSourceId: SOURCE }),
  ).toEqual({ ok: false, error: { code: "source_unavailable" } });
});

// fails if: #1319's storage sums are asked without the token, the prefixed workspace or the files, keep the
// Connectors' prefixes, or Connectors that answer 503 pass as an empty workspace
it("reads the storage of the workspace's files and attachments in the domain's ids, and rejects when they are down", async () => {
  const connectors = await fakeConnectors({
    "POST /v1/storage": {
      status: 200,
      body: {
        data_sources: [{ data_source_id: `datasource_${SOURCE}`, files: 2, file_bytes: 30 }],
        attachments: { files: 1, bytes: 7 },
        files: [{ file_id: `file_${FILE}`, size_bytes: 10 }],
      },
    },
  });
  const down = await fakeConnectors({ "POST /v1/storage": { status: 503, body: { code: "unavailable" } } });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  const usage = await sources.storageUsage(WORKSPACE, [FILE]);
  const refused = await createConnectorsLibrarySources({ url: down.url, token: TOKEN })
    .storageUsage(WORKSPACE, [])
    .catch((error: unknown) => error);

  expect(usage).toEqual({
    dataSources: [{ dataSourceId: SOURCE, files: 2, fileBytes: 30 }],
    attachments: { files: 1, bytes: 7 },
    files: [{ fileId: FILE, sizeBytes: 10 }],
  });
  expect(
    connectors.received.map((request) => [request.method, request.url, request.authorization, request.json]),
  ).toEqual([
    ["POST", "/v1/storage", `Bearer ${TOKEN}`, { workspace_id: `workspace_${WORKSPACE}`, file_ids: [`file_${FILE}`] }],
  ]);
  expect(refused).toBeInstanceOf(ServiceUnavailableError);
});

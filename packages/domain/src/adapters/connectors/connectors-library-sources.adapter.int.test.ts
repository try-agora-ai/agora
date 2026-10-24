import { createServer } from "node:http";
import { ConnectorsContract } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import { createConnectorsLibrarySources } from "./connectors-library-sources.ts";

const TOKEN = "test-token-the-api-uses-on-connectors-00";
const WORKSPACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const CONNECTION = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const SOURCE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";
const FILE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";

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

// fails if: the file leaves without the token, without metadata the Connectors accept, or with other bytes; or the
// answer keeps the Connectors' prefixes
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
  });

  expect(stored).toEqual({
    id: FILE,
    name: "Plan.md",
    kind: "md",
    sizeBytes: 14,
    status: "truncated",
    textBytes: 9,
    failureCode: null,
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
    },
    text: "# Plan\nFriday.",
  });
});

// fails if: the list is asked for another workspace or Connection, or comes back in the Connectors' ids
it("lists the files of the Connection in its workspace, in the domain's ids", async () => {
  const connectors = await fakeConnectors({ "GET /v1/files": { status: 200, body: { files: [storedFile] } } });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  const files = await sources.listFiles(WORKSPACE, CONNECTION);

  expect(files.map((file) => [file.id, file.status])).toEqual([[FILE, "truncated"]]);
  expect(connectors.received.map((request) => [request.method, request.url, request.authorization])).toEqual([
    ["GET", `/v1/files?workspace_id=workspace_${WORKSPACE}&connection_id=connection_${CONNECTION}`, `Bearer ${TOKEN}`],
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
    "ConnectorsError: The Connectors are not configured: set CONNECTORS_URL and CONNECTORS_API_TOKEN",
  );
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

// fails if: the reconnection does not reach the Connectors with the token and the Connection in their form, a
// connector that needs reconnecting is read as authorized, or the Connectors down or refusing pass for resumed (#255)
it("tells the Connectors a Connection was reconnected, reads one that needs it, and the Connectors down are unavailable", async () => {
  const connectors = await fakeConnectors({
    "POST /v1/connectors/reconnected": { status: 204, body: null },
    "GET /v1/connectors/sync": {
      status: 200,
      body: { ...syncing, connection_state: "needs_reconnecting", reconnect_reason: "provider_unauthorized" },
    },
  });
  const sources = createConnectorsLibrarySources({ url: connectors.url, token: TOKEN });

  expect(await sources.reconnected(WORKSPACE, CONNECTION, true)).toEqual({ ok: true, value: undefined });
  expect(await sources.readSync(WORKSPACE, CONNECTION)).toMatchObject({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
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

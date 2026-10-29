import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import type { FinishedUpsert } from "../upserts/upserts.ts";
import { createApp } from "./app.ts";

// #244: the Connectors' internal HTTP: only the API calls it, with its token.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";
const document = {
  workspace_id: toPublicId("workspace", workspaceId),
  data_source_id: dataSourceId,
  document_id: "notion-page-1",
  kind: "page",
  title: "Plan",
  parents: ["notion-page-1"],
  sections: [{ level: 0, content: "Friday, as planned." }],
  updated_at_ms: 1_760_000_000_000,
};

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(() => {
  db = testDb();
  return () => closeDb(db);
});
afterAll(() => removeTestBucket(bucket));

function appWith(launcher = new FakeUpsertLauncher()) {
  // The Core is never reached here: the routes stop at the queue's door.
  const deps = testDeps({ db, bucket, coreUrl: "http://127.0.0.1:9", launcher });
  return { app: createApp(deps, { apiToken: API_TOKEN }), launcher };
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

// fails if: an internal route answers a caller without the API's token, or with another token
it.each([
  ["no token", {}],
  ["another token", { authorization: "Bearer token-of-someone-else-entirely-00000000" }],
  ["the token without the scheme", { authorization: API_TOKEN }],
])("an internal route with %s is refused, and nothing is queued", async (_case, headers) => {
  const { app, launcher } = appWith();

  const queued = await app.request("/v1/upserts", post(document, headers));
  const read = await app.request(
    `/v1/upserts/latest?workspace_id=${document.workspace_id}&data_source_id=${dataSourceId}&document_id=notion-page-1`,
    { headers },
  );

  expect([queued.status, read.status]).toEqual([401, 401]);
  expect(await queued.json()).toEqual({
    type: "about:blank",
    title: "Unauthorized",
    status: 401,
    code: "unauthorized",
  });
  expect(launcher.launched).toEqual([]);
});

// fails if: the health check asks for a token or cannot be distinguished from the Core and vault
it("the health check identifies Connectors without the token", async () => {
  const { app } = appWith();

  const response = await app.request("/health");

  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 200,
    body: { status: "ok", service: "connectors" },
  });
});

// fails if: the API's document is not queued, or its result is not read back by its workspace
it("a document posted with the token is queued, and its result is read in its workspace only", async () => {
  const { app, launcher } = appWith();
  const auth = { authorization: `Bearer ${API_TOKEN}` };

  const queued = await app.request("/v1/upserts", post(document, auth));
  const latest = (workspace: string) =>
    app.request(
      `/v1/upserts/latest?workspace_id=${workspace}&data_source_id=${dataSourceId}&document_id=notion-page-1`,
      { headers: auth },
    );
  const mine = await latest(document.workspace_id);
  const other = await latest(toPublicId("workspace", "0199e5c2-0000-7000-8000-0000000000a2"));

  expect({ status: queued.status, body: await queued.json() }).toEqual({ status: 202, body: { status: "queued" } });
  expect(launcher.launched).toHaveLength(1);
  expect({ status: mine.status, body: await mine.json() }).toEqual({
    status: 200,
    body: { status: "queued", text_bytes: null, attempts: 0, failure_code: null },
  });
  expect(other.status).toBe(404);
});

// fails if: a body that is not the Core's upsert request is queued, to fail later inside the workflow
it("a body that is not a document is refused before it is queued", async () => {
  const { app, launcher } = appWith();

  const response = await app.request(
    "/v1/upserts",
    post({ ...document, parents: [] }, { authorization: `Bearer ${API_TOKEN}` }),
  );

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ status: 400, code: "invalid_request" });
  expect(launcher.launched).toEqual([]);
});

/** A launcher Temporal refuses, as when its server is out of reach. */
class RefusingLauncher extends FakeUpsertLauncher {
  override async launch(): Promise<void> {
    throw new Error("Temporal start refused");
  }
}

// fails if: an upsert whose launch failed, and so may have been accepted by Temporal, is ended as failed, or the caller
// is told to send again a document the queue already holds (#325)
it("a document whose launch fails is accepted and stays queued for the recovery, without being counted as ended", async () => {
  const ended: FinishedUpsert[] = [];
  const deps = testDeps({ db, bucket, coreUrl: "http://127.0.0.1:9", launcher: new RefusingLauncher(), ended });
  const app = createApp(deps, { apiToken: API_TOKEN });
  const auth = { authorization: `Bearer ${API_TOKEN}` };

  const queued = await app.request("/v1/upserts", post(document, auth));
  const latest = await app.request(
    `/v1/upserts/latest?workspace_id=${document.workspace_id}&data_source_id=${dataSourceId}&document_id=notion-page-1`,
    { headers: auth },
  );

  expect(queued.status).toBe(202);
  expect(await latest.json()).toEqual({ status: "queued", text_bytes: null, attempts: 0, failure_code: null });
  expect(ended).toEqual([]);
});

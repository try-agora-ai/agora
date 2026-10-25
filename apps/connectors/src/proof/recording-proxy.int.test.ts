import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { createHttpNotionApi } from "../adapters/http-notion-api.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { ACME, FakeNotion, NOTION_VERSION } from "../testing/fake-notion.ts";
import { RecordingProxy } from "./recording-proxy.ts";

const TOKEN = "secret_canary-proof-notion-token";

let notion: FakeNotion | undefined;
let drive: FakeDrive | undefined;
let proxy: RecordingProxy | undefined;
let cut: Server | undefined;

afterEach(async () => {
  await proxy?.close();
  cut?.closeAllConnections();
  cut?.close();
  cut = undefined;
  await notion?.close();
  await drive?.close();
  proxy = undefined;
  notion = undefined;
  drive = undefined;
});

const apiThrough = (url: string, waits: number[]) =>
  createHttpNotionApi({
    url,
    version: NOTION_VERSION,
    token: TOKEN,
    minIntervalMs: 0,
    maxRateLimitWaits: 5,
    maxInlineWaitMs: 10_000,
    timeoutMs: 10_000,
    now: () => 0,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    recordCall: () => undefined,
    beforeEachCall: () => Promise.resolve(),
  });

// fails if: the proxy changes what the adapter gets (the call, the token, Notion's wait), or the shapes are not kept by
// route and status
it("the adapter reads through the proxy as it reads the service, and the proxy keeps each answer's shape by route", async () => {
  notion = await new FakeNotion({ token: TOKEN }).start();
  proxy = await new RecordingProxy({ target: notion.url, maps: ["properties"] }).start();
  const waits: number[] = [];
  const api = apiThrough(proxy.url, waits);

  notion.rateLimitNext(1, 2);
  const page = await api.page(ACME.handbook);
  const missing = await api.page("00000000-0000-4000-8000-000000000000").catch((error: unknown) => error);

  expect(page.id).toBe(ACME.handbook);
  expect(waits).toEqual([2000]);
  expect(missing).toBeInstanceOf(NotionApiError);
  expect([...proxy.shapes.keys()].sort()).toEqual([
    "GET /v1/pages/:id 200",
    "GET /v1/pages/:id 404",
    "GET /v1/pages/:id 429",
  ]);
  expect(proxy.shapes.get("GET /v1/pages/:id 200")).toContain("properties.*.title[].plain_text: string");
  expect(proxy.shapes.get("GET /v1/pages/:id 404")).toContain("code: string");
});

// fails if: the token, an id or a word of the account reaches what the proxy keeps
it("what the proxy keeps holds no value of the answers nor of the calls", async () => {
  notion = await new FakeNotion({ token: TOKEN }).start();
  proxy = await new RecordingProxy({ target: notion.url, maps: ["properties"] }).start();

  await apiThrough(proxy.url, []).page(ACME.handbook);

  const kept = JSON.stringify([...proxy.shapes].map(([route, shape]) => [route, [...shape]]));
  expect(kept).not.toContain(TOKEN);
  expect(kept).not.toContain(ACME.handbook);
  expect(kept).not.toContain("Handbook");
});

// fails if: an answer that is not JSON (an export, a download) breaks the proxy or is kept with its bytes or its type
it("an answer that is not JSON is kept as one, without its bytes nor its type", async () => {
  drive = await new FakeDrive({ token: TOKEN }).start();
  proxy = await new RecordingProxy({ target: drive.url, maps: [] }).start();

  const answer = await fetch(
    `${proxy.url}/drive/v3/files/${ACME_DRIVE.vacation}/export?mimeType=text%2Fmarkdown&supportsAllDrives=true`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  );

  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect((await answer.text()).length).toBeGreaterThan(0);
  expect([...proxy.shapes]).toEqual([
    ["GET /drive/v3/files/:id/export?mimeType=text/markdown 200", new Set(["$: not json"])],
  ]);
});

// fails if: an answer cut after its headers leaves the call through the proxy hanging (its body read outside the
// proxy's handling, a rejection nobody catches), instead of failing as the network would without the proxy
it("an answer cut after its headers fails the call through the proxy, as the network would", async () => {
  cut = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "content-length": "100" });
    // Once the headers and a part of the body are on the wire, the connection drops.
    response.write('{"object":', () => response.destroy());
  });
  cut.listen(0, "127.0.0.1");
  await once(cut, "listening");
  const address = cut.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  proxy = await new RecordingProxy({ target: `http://127.0.0.1:${address.port}`, maps: [] }).start();

  const failure = await fetch(`${proxy.url}/v1/pages/x`, { signal: AbortSignal.timeout(3_000) })
    .then((answer) => answer.text())
    .catch((error: unknown) => error);

  // A network failure, not the client's own timeout.
  expect(failure).toBeInstanceOf(TypeError);
  expect(proxy.shapes.size).toBe(0);
});

// fails if: a header's value the service sent reaches the shapes, and so the report (the reviewer's round 3:
// `$: text/runtimeheadercanary` on stdout and in the `--report` file)
it("keeps no value of a header of the answer", async () => {
  cut = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/runtimeheadercanary" }).end("");
  });
  cut.listen(0, "127.0.0.1");
  await once(cut, "listening");
  const address = cut.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  proxy = await new RecordingProxy({ target: `http://127.0.0.1:${address.port}`, maps: [] }).start();

  const answer = await fetch(`${proxy.url}/v1/pages/x`);

  expect(answer.headers.get("content-type")).toBe("text/runtimeheadercanary");
  expect([...proxy.shapes]).toEqual([["GET /v1/pages/:id 200", new Set(["$: not json"])]]);
});

// fails if: a JSON answer that does not parse is kept by a type out of the shapes' closed vocabulary, which the report
// then tells as an entry out of the safe form instead of what it is
it("a JSON answer that does not parse is kept as not JSON", async () => {
  cut = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end('{"object":');
  });
  cut.listen(0, "127.0.0.1");
  await once(cut, "listening");
  const address = cut.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  proxy = await new RecordingProxy({ target: `http://127.0.0.1:${address.port}`, maps: [] }).start();

  await (await fetch(`${proxy.url}/v1/pages/x`)).text();

  expect([...proxy.shapes]).toEqual([["GET /v1/pages/:id 200", new Set(["$: not json"])]]);
});

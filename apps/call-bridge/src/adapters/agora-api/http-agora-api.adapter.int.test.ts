import { createServer, type IncomingMessage, type Server } from "node:http";
import { toPublicId } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import { AgoraApiError } from "../../ports/agora-api.ts";
import { createHttpAgoraApi } from "./http-agora-api.ts";

// #1216 (ADR-0140): our translation to the API's internal routes of the bridge, against an HTTP server that stands in
// for the API: the paths, the bridge's token, the bodies, and every answer read with the contract's schema.

const TOKEN = "a-call-bridge-token-of-32-chars-at-least";
const CALL = toPublicId("call", "019a0000-0000-7000-8000-0000000000ca");
const ADA = toPublicId("user", "019a0000-0000-7000-8000-0000000000ad");

type Seen = { method: string; path: string; authorization: string | undefined; body: unknown };
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString();
  return text === "" ? undefined : JSON.parse(text);
};

/** An API that answers each path with a status and a body, and keeps what it was asked. */
async function fakeApi(answers: Record<string, [number, unknown]>) {
  const seen: Seen[] = [];
  server = createServer(async (request, response) => {
    const path = request.url ?? "";
    seen.push({
      method: request.method ?? "",
      path,
      authorization: request.headers.authorization,
      body: await readBody(request),
    });
    const [status, body] = answers[path] ?? [404, { code: "not_found" }];
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake API is not listening on a port");
  const { port } = address;
  return { seen, api: createHttpAgoraApi({ url: `http://127.0.0.1:${port}/`, token: TOKEN }) };
}

// fails if: the bridge calls another path, without its token, or reads an answer it should refuse
it("lists, joins and writes on the bridge's routes, with its token", async () => {
  const join = { callId: CALL, url: "wss://media.test", room: CALL, agents: [] };
  const { seen, api } = await fakeApi({
    "/internal/call-bridge/calls": [200, { calls: [{ callId: CALL }] }],
    [`/internal/call-bridge/calls/${CALL}/join`]: [200, join],
    [`/internal/call-bridge/calls/${CALL}/utterances`]: [201, { seq: 7 }],
  });

  expect(await api.listCalls()).toEqual([CALL]);
  expect(await api.joinCall(CALL)).toEqual(join);
  const turn = { speaker: ADA, key: "k1", text: "Hello", durationMs: 900 };
  expect(await api.postUtterance(CALL, turn)).toBe(7);

  expect(seen).toEqual([
    { method: "GET", path: "/internal/call-bridge/calls", authorization: `Bearer ${TOKEN}`, body: undefined },
    {
      method: "POST",
      path: `/internal/call-bridge/calls/${CALL}/join`,
      authorization: `Bearer ${TOKEN}`,
      body: undefined,
    },
    {
      method: "POST",
      path: `/internal/call-bridge/calls/${CALL}/utterances`,
      authorization: `Bearer ${TOKEN}`,
      body: turn,
    },
  ]);
});

// fails if: a call that ended looks like a failure, or a refusal or a malformed answer passes as data
it("reads 404 as nothing there, and a refusal or an answer out of the contract as an error", async () => {
  const { api } = await fakeApi({
    "/internal/call-bridge/calls": [401, { code: "unauthorized" }],
    [`/internal/call-bridge/calls/${CALL}/join`]: [200, { callId: CALL }],
  });
  expect(await api.postUtterance(CALL, { speaker: ADA, key: "k", text: "x", durationMs: 1 })).toBeNull();
  await expect(api.listCalls()).rejects.toEqual(new AgoraApiError("list the calls", 401));
  await expect(api.joinCall(CALL)).rejects.toBeInstanceOf(AgoraApiError);
});

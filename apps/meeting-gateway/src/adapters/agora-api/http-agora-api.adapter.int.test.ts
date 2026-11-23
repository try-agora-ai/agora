import { createServer, type IncomingMessage, type Server } from "node:http";
import { toPublicId } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import { AgoraApiError } from "../../ports/agora-api.ts";
import { createHttpAgoraApi } from "./http-agora-api.ts";

// #1243 (ADR-0144): our translation to the API's internal routes of the meeting gateway, against an HTTP server that
// stands in for the API: the paths, the gateway's token, the bodies, and every answer read with the contract's schema.

const TOKEN = "a-meeting-gateway-token-of-32-chars-at-least";
const CALL = toPublicId("call", "019a0000-0000-7000-8000-0000000000ca");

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
    if (status === 204) response.writeHead(204).end();
    else response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake API is not listening on a port");
  return { seen, api: createHttpAgoraApi({ url: `http://127.0.0.1:${address.port}/`, token: TOKEN }) };
}

const meeting = {
  callId: CALL,
  meetingUrl: "https://meet.google.com/abc-defg-hij",
  name: "Atlas (Ágora IA)",
  notice: "Hi, I'm Atlas.",
  livekit: { url: "wss://media.test", room: CALL, token: "token" },
};

// fails if: the gateway calls another path, without its token, or misreads a meeting or a report's answer
it("claims a meeting and reports a state on the gateway's paths, with its token", async () => {
  const { api, seen } = await fakeApi({
    "/internal/meeting-gateway/meetings/claim": [200, meeting],
    [`/internal/meeting-gateway/calls/${CALL}/state`]: [200, { leave: false }],
  });

  expect(await api.claim()).toEqual(meeting);
  expect(await api.report(CALL, "lobby")).toEqual({ leave: false });
  expect(seen).toEqual([
    {
      method: "POST",
      path: "/internal/meeting-gateway/meetings/claim",
      authorization: `Bearer ${TOKEN}`,
      body: undefined,
    },
    {
      method: "POST",
      path: `/internal/meeting-gateway/calls/${CALL}/state`,
      authorization: `Bearer ${TOKEN}`,
      body: { state: "lobby" },
    },
  ]);
});

// fails if: no meeting waiting, or a call the API forgot, is read as anything but nothing and leave
it("reads 204 as no meeting, and a call the API does not know as one to leave", async () => {
  const { api } = await fakeApi({ "/internal/meeting-gateway/meetings/claim": [204, null] });

  expect(await api.claim()).toBeNull();
  expect(await api.report(CALL, "in_call")).toEqual({ leave: true });
});

// fails if: an answer out of the contract, or a failing API, is taken as a meeting
it("refuses an answer out of the contract, and a failing API", async () => {
  const { api } = await fakeApi({
    "/internal/meeting-gateway/meetings/claim": [200, { ...meeting, meetingUrl: "not a link" }],
    [`/internal/meeting-gateway/calls/${CALL}/state`]: [500, { code: "internal_error" }],
  });

  await expect(api.claim()).rejects.toThrow(AgoraApiError);
  await expect(api.report(CALL, "in_call")).rejects.toThrow(new AgoraApiError("take a state", 500));
});

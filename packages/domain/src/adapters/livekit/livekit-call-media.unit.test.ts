import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AccessToken, TokenVerifier } from "livekit-server-sdk";
import { afterEach, expect, it } from "vitest";
import { CallMediaError } from "../../ports/call-media.ts";
import { createLiveKitCallMedia } from "./livekit-call-media.ts";

const KEY = "APIkey123";
const SECRET = "a-livekit-secret-of-at-least-32-chars!!";
const media = createLiveKitCallMedia({ url: "wss://agora.livekit.test", apiKey: KEY, apiSecret: SECRET });

/** The claims of a token whose signature the LiveKit server would accept with our key. */
async function claimsOf(token: string) {
  const verified = await new TokenVerifier(KEY, SECRET).verify(token);
  const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
  return { verified, lifetime: payload.exp - payload.nbf };
}

// fails if: the token lets the person into another room, under another identity, for longer than asked, or publish
// anything but their microphone (video and screen share are out of the call, ADR-0138)
it("a person's token joins only the call's room, as their user id, for the time asked", async () => {
  const token = await media.joinToken({
    room: "call_abc",
    identity: "user_ada",
    name: "Ada Lovelace",
    kind: "person",
    ttlSeconds: 300,
  });

  const { verified, lifetime } = await claimsOf(token);
  expect(verified.sub).toBe("user_ada");
  expect(verified.name).toBe("Ada Lovelace");
  expect(verified.kind).toBe("standard");
  expect(verified.video).toEqual({
    room: "call_abc",
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
    canPublishSources: ["microphone"],
  });
  expect(lifetime).toBe(300);
});

// fails if: the meeting gateway cannot tell the room who speaks in the meeting, or publishes more than its voice
it("the meeting gateway's token may send data to the room, and publish only its microphone", async () => {
  const token = await media.joinToken({
    room: "call_abc",
    identity: "meeting_abc",
    name: "Meeting",
    kind: "meeting",
    ttlSeconds: 900,
  });

  const { verified } = await claimsOf(token);
  expect(verified.sub).toBe("meeting_abc");
  expect(verified.video).toEqual({
    room: "call_abc",
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canPublishSources: ["microphone"],
  });
});

// fails if: an agent's participant is shown as a person to the others in the room
it("an agent's token marks it as an agent", async () => {
  const token = await media.joinToken({
    room: "call_abc",
    identity: "agent_atlas",
    name: "Atlas",
    kind: "agent",
    ttlSeconds: 60,
  });

  const { verified } = await claimsOf(token);
  expect(verified.sub).toBe("agent_atlas");
  expect(verified.kind).toBe("agent");
  expect(verified.video?.room).toBe("call_abc");
});

const joined = JSON.stringify({
  event: "participant_joined",
  id: "EV_1",
  createdAt: "1700000000",
  room: { sid: "RM_1", name: "call_abc" },
  participant: { sid: "PA_1", identity: "user_ada", name: "Ada Lovelace" },
});

/** The `Authorization` header LiveKit sends: a token of the key, with the body's SHA-256 in it. */
async function signed(body: string, secret = SECRET) {
  const token = new AccessToken(KEY, secret);
  token.sha256 = createHash("sha256").update(body).digest("base64");
  return token.toJwt();
}

it("reads a webhook signed with our key", async () => {
  expect(await media.readWebhook(joined, { authorization: await signed(joined) })).toEqual({
    kind: "participant_joined",
    room: "call_abc",
    identity: "user_ada",
  });
});

// fails if: a webhook with a missing, wrong or forged signature is read
it.each<[string, () => Promise<string | null>]>([
  ["missing", async () => null],
  ["of another secret", () => signed(joined, "another-secret-of-at-least-32-chars!!!")],
  ["of another body", () => signed(joined.replace("user_ada", "user_eve"))],
  ["that is not a token", async () => "not-a-token"],
])("refuses a signature %s", async (_name, authorization) => {
  expect(await media.readWebhook(joined, { authorization: await authorization() })).toBeNull();
});

it.each<[string, object, object]>([
  [
    "a participant left",
    { event: "participant_left", room: { name: "call_abc" }, participant: { identity: "agent_atlas" } },
    { kind: "participant_left", room: "call_abc", identity: "agent_atlas" },
  ],
  [
    "the room finished",
    { event: "room_finished", room: { name: "call_abc" } },
    { kind: "room_finished", room: "call_abc" },
  ],
  ["a track was published", { event: "track_published", room: { name: "call_abc" } }, { kind: "ignored" }],
])("translates the webhook when %s", async (_name, body, expected) => {
  const raw = JSON.stringify(body);
  expect(await media.readWebhook(raw, { authorization: await signed(raw) })).toEqual(expected);
});

type Seen = { path: string; authorized: boolean; body: unknown };
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** A LiveKit server on the network edge: answers every Twirp call with `answer`, and keeps what it was asked. */
async function liveKitServer(answer: (path: string) => { status: number; body: object }) {
  const seen: Seen[] = [];
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const path = req.url ?? "";
      seen.push({ path, authorized: req.headers.authorization?.startsWith("Bearer ") ?? false, body: JSON.parse(raw) });
      const { status, body } = answer(path);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake LiveKit server is not on a port");
  const { port } = address;
  const local = createLiveKitCallMedia({ url: `ws://127.0.0.1:${port}`, apiKey: KEY, apiSecret: SECRET });
  return { local, seen };
}

// fails if: the room is opened under another name, or closes as soon as it is empty, before anyone joined
it("opens the call's room, kept for a while with no one in it", async () => {
  const { local, seen } = await liveKitServer(() => ({ status: 200, body: { name: "call_abc", sid: "RM_1" } }));

  await local.openRoom("call_abc");

  expect(seen).toEqual([
    {
      path: "/twirp/livekit.RoomService/CreateRoom",
      authorized: true,
      body: { name: "call_abc", emptyTimeout: 600, departureTimeout: 120 },
    },
  ]);
});

it("closing a room that is gone already is a success", async () => {
  const { local, seen } = await liveKitServer(() => ({
    status: 404,
    body: { code: "not_found", msg: "requested room does not exist" },
  }));

  await local.closeRoom("call_abc");

  expect(seen.map((one) => [one.path, one.body])).toEqual([
    ["/twirp/livekit.RoomService/DeleteRoom", { room: "call_abc" }],
  ]);
});

// fails if: a failure of the media server passes for a closed room
it("a room the server cannot close fails with the operation and the status", async () => {
  const { local } = await liveKitServer(() => ({ status: 401, body: { code: "unauthenticated", msg: "invalid key" } }));

  const error = await local.closeRoom("call_abc").catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(CallMediaError);
  expect(error).toMatchObject({ operation: "close_room", status: 401 });
});

// fails if: the person is taken out of another room, or under another identity
it("takes a participant out of the call's room", async () => {
  const { local, seen } = await liveKitServer(() => ({ status: 200, body: {} }));

  await local.removeParticipant({ room: "call_abc", identity: "user_ada" });

  expect(seen).toEqual([
    {
      path: "/twirp/livekit.RoomService/RemoveParticipant",
      authorized: true,
      body: { room: "call_abc", identity: "user_ada" },
    },
  ]);
});

it("taking out a participant who is not in the room is a success", async () => {
  const { local } = await liveKitServer(() => ({
    status: 404,
    body: { code: "not_found", msg: "participant not found" },
  }));

  await expect(local.removeParticipant({ room: "call_abc", identity: "user_ada" })).resolves.toBeUndefined();
});

// fails if: a failure of the media server passes for a person taken out
it("a participant the server cannot take out fails with the operation and the status", async () => {
  const { local } = await liveKitServer(() => ({ status: 503, body: { code: "unavailable", msg: "try later" } }));

  const error = await local
    .removeParticipant({ room: "call_abc", identity: "user_ada" })
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(CallMediaError);
  expect(error).toMatchObject({ operation: "remove_participant", status: 503 });
});

// fails if: the people of another room are listed, or anything but their identities comes out (#1294)
it("lists the identities in the call's room", async () => {
  const { local, seen } = await liveKitServer(() => ({
    status: 200,
    body: {
      participants: [
        { sid: "PA_1", identity: "user_ada", name: "Ada" },
        { sid: "PA_2", identity: "agent_scout", name: "Scout" },
      ],
    },
  }));

  expect(await local.listParticipants("call_abc")).toEqual(["user_ada", "agent_scout"]);
  expect(seen).toEqual([
    { path: "/twirp/livekit.RoomService/ListParticipants", authorized: true, body: { room: "call_abc" } },
  ]);
});

it("a room that is gone has nobody in it", async () => {
  const { local } = await liveKitServer(() => ({
    status: 404,
    body: { code: "not_found", msg: "requested room does not exist" },
  }));

  expect(await local.listParticipants("call_abc")).toEqual([]);
});

// fails if: a failure of the media server passes for an empty room
it("a room the server cannot list fails with the operation and the status", async () => {
  const { local } = await liveKitServer(() => ({ status: 503, body: { code: "unavailable", msg: "try later" } }));

  const error = await local.listParticipants("call_abc").catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(CallMediaError);
  expect(error).toMatchObject({ operation: "list_participants", status: 503 });
});

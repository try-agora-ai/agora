import { ActiveCallResponse, CallJoinResponse, CallResponse, Problem, toPublicId } from "@agora/contracts";
import {
  FAKE_CALL_MEDIA_SIGNATURE,
  fakeCallMedia,
  makeTestDeps,
  personIn,
  roomWithAgent,
  signIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1214 (ADR-0138): a call inside the Room, through LiveKit: start it, get into it, and the media server's webhooks.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

/** Ada's Room with a call inside it, started through the route. */
async function roomInACall() {
  const media = fakeCallMedia();
  const deps = makeTestDeps({ callMedia: media });
  const app = createApp(deps);
  const mine = await roomWithAgent(deps, ada);
  const headers = await signIn(deps, "google", ada);
  const room = toPublicId("room", mine.roomId);
  const json = new Headers(headers);
  json.set("content-type", "application/json");
  const started = await expectJson(
    await app.request(`/rooms/${room}/calls`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ eventId: crypto.randomUUID(), agentIds: [toPublicId("agent", mine.agentId)] }),
    }),
    201,
    CallResponse,
  );
  // #1294: the start answers the call as before, without the people a tab with an earlier bundle would refuse.
  expect(started).not.toHaveProperty("people");
  return { deps, app, media, mine, headers, room, callId: started.callId };
}

// fails if: a member gets a token for another room or identity, or the answer leaves the contract
it("a member of the Room gets where to connect and a token for the call's room, as their user", async () => {
  const { deps, app, media, mine, headers, room, callId } = await roomInACall();

  const joined = await expectJson(
    await app.request(`/rooms/${room}/call/join`, { method: "POST", headers }),
    200,
    CallJoinResponse,
  );

  const identity = toPublicId("user", mine.owner.userId);
  expect(joined).toEqual({
    callId,
    url: "wss://media.test",
    token: `token:${identity}@${callId}`,
    room: callId,
    identity,
  });
  expect(media.opened).toEqual([callId]);
  expect(deps.logger.lines.some((line) => line.msg === "call join token issued" && line.userId === identity)).toBe(
    true,
  );
});

// fails if: someone outside the Room, in the workspace or in another, can tell there is a call or get into it
it("answers 404 to who is not an active member of the Room, in the workspace or another one", async () => {
  const { deps, app, media, mine, room } = await roomInACall();
  const outsideRoom = await personIn(deps, mine.owner.workspaceId, bob, "member");
  await roomWithAgent(deps, zed);
  const otherWorkspace = await signIn(deps, "google", zed);

  for (const headers of [outsideRoom.headers, otherWorkspace]) {
    const refused = await expectJson(
      await app.request(`/rooms/${room}/call/join`, { method: "POST", headers }),
      404,
      Problem,
    );
    expect(refused.code).toBe("not_found");
  }
  expect(media.tokens).toEqual([]);
});

// fails if: a webhook is read without its signature, or the media server closing the room leaves the call active
it("reads only a signed webhook, and the room closing ends the call", async () => {
  const { app, headers, room, callId } = await roomInACall();
  const finished = JSON.stringify({ kind: "room_finished", room: callId });

  const forged = await app.request("/internal/call-media/webhooks", {
    method: "POST",
    headers: { authorization: "forged" },
    body: finished,
  });
  expect(forged.status).toBe(401);
  const stillActive = await expectJson(
    await app.request(`/rooms/${room}/calls/active`, { headers }),
    200,
    ActiveCallResponse,
  );
  expect(stillActive.call?.callId).toBe(callId);

  const signed = await app.request("/internal/call-media/webhooks", {
    method: "POST",
    headers: { authorization: FAKE_CALL_MEDIA_SIGNATURE },
    body: finished,
  });
  expect(signed.status).toBe(204);
  const after = await expectJson(
    await app.request(`/rooms/${room}/calls/active`, { headers }),
    200,
    ActiveCallResponse,
  );
  expect(after.call).toBeNull();
});

// fails if: the call in progress does not list its people by public id to whoever asks, lists an agent as a person,
// sends the new field to a client that did not ask (a tab with an earlier bundle reads the call strictly), or answers
// someone of another workspace with anything but 404 (#1294)
it("the call in progress lists the people in its room only when asked, and is 404 to another workspace", async () => {
  const { deps, app, media, mine, headers, room, callId } = await roomInACall();
  const ada = toPublicId("user", mine.owner.userId);
  media.participants.set(callId, [ada, toPublicId("agent", mine.agentId)]);

  const asked = await expectJson(
    await app.request(`/rooms/${room}/calls/active?include=people`, { headers }),
    200,
    ActiveCallResponse,
  );
  expect(asked.call?.people).toEqual([{ userId: ada }]);
  const plain = await expectJson(
    await app.request(`/rooms/${room}/calls/active`, { headers }),
    200,
    ActiveCallResponse,
  );
  expect(plain.call).not.toHaveProperty("people");

  await roomWithAgent(deps, zed);
  const theirs = await signIn(deps, "google", zed);
  const outside = await app.request(`/rooms/${room}/calls/active?include=people`, { headers: theirs });
  expect(outside.status).toBe(404);
  Problem.parse(await outside.json());
});

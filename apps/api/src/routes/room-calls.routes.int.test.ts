import { Problem, RoomCallResponse, RoomCallsResponse, toPublicId } from "@agora/contracts";
import {
  callWithLines,
  fakeCallMedia,
  fakeCallServices,
  makeTestDeps,
  personIn,
  roomWithAgent,
  signIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1043: the Room's Meetings, through the routes the web reads for the list and for one call's page.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

// fails if: the routes answer outside the contract, leave out a call's lines, or name a call of the Room as an external
// meeting (#1293)
it("answers the Room's reader with its calls and a call's transcript, within the contract", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices(), callMedia: fakeCallMedia() });
  const app = createApp(deps);
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines: ["Hello.", "Bye."], end: true });
  const headers = await signIn(deps, "google", ada);
  const room = toPublicId("room", roomId);
  const call = toPublicId("call", callId);

  const list = await expectJson(await app.request(`/rooms/${room}/calls`, { headers }), 200, RoomCallsResponse);
  const page = await expectJson(await app.request(`/rooms/${room}/calls/${call}`, { headers }), 200, RoomCallResponse);

  expect(
    list.calls.map(({ callId: id, state, platform, title, lines, hasSummary, agents }) => [
      id,
      state,
      platform,
      title,
      lines,
      hasSummary,
      agents,
    ]),
  ).toEqual([
    [call, "ended", "livekit", "Room call", 2, false, [{ agentId: toPublicId("agent", agentId), name: "Atlas" }]],
  ]);
  expect(page.transcript.map((line) => `${line.speaker.name}: ${line.text}`)).toEqual(["Ada: Hello.", "Ada: Bye."]);
  expect(page.summary).toBeNull();
});

// fails if: a person of the workspace who is not in the Room, or of another workspace, can tell the Room has calls
it("answers 404 to who cannot read the Room, in the workspace or in another one", async () => {
  const deps = makeTestDeps({ calls: fakeCallServices(), callMedia: fakeCallMedia() });
  const app = createApp(deps);
  const mine = await roomWithAgent(deps, ada);
  const theirs = await roomWithAgent(deps, zed);
  const { callId } = await callWithLines(deps, mine.owner, { ...mine, lines: ["Private."], end: false });
  const outsideRoom = await personIn(deps, mine.owner.workspaceId, bob, "member");
  const otherWorkspace = await signIn(deps, "google", zed);
  const room = toPublicId("room", mine.roomId);
  const call = toPublicId("call", callId);
  const paths = [`/rooms/${room}/calls`, `/rooms/${room}/calls/${call}`];

  for (const headers of [outsideRoom.headers, otherWorkspace]) {
    for (const path of paths) {
      const refused = await expectJson(await app.request(path, { headers }), 404, Problem);
      expect(refused.code).toBe("not_found");
    }
  }
  // The call through a Room of the other workspace, where its id is not found either.
  const through = `/rooms/${toPublicId("room", theirs.roomId)}/calls/${call}`;
  expect((await app.request(through, { headers: otherWorkspace })).status).toBe(404);
});

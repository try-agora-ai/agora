import { Problem, RoomCollectionListResponse, RoomKnowledgeResponse, toPublicId } from "@agora/contracts";
import {
  connectedCollectionInRoom,
  joinWorkspace,
  makeTestDeps,
  ownerOfNewWorkspace,
  roomWithAgent,
  signIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #758 (ADR-0082): the Room reads the Collections its agents bring; nobody links or unlinks one to it.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const EVENT_ID = "0199e5c2-7f3a-7b4c-8d5e-000000000001";

// fails if: a route of the Rooms' links still answers, to the Room's own admin, with a valid body
it("the routes that linked, unlinked and offered Collections answer 404 to the Room's admin", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const { collectionId } = await connectedCollectionInRoom(deps, owner, roomId);
  const session = await signIn(deps, "google", ada);
  const room = toPublicId("room", roomId);
  const collection = toPublicId("collection", collectionId);

  const answers = [
    await app.request(`/rooms/${room}/collections`, {
      method: "POST",
      headers: json(session),
      body: JSON.stringify({ eventId: EVENT_ID, collectionId: collection }),
    }),
    await app.request(`/rooms/${room}/collections/${collection}`, {
      method: "DELETE",
      headers: json(session),
      body: JSON.stringify({ eventId: EVENT_ID }),
    }),
    await app.request(`/rooms/${room}/collections/linkable`, { headers: session }),
  ];

  expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404]);
  const listed = await expectJson(
    await app.request(`/rooms/${room}/collections`, { headers: session }),
    200,
    RoomCollectionListResponse,
  );
  expect(listed.collections.map((each) => each.name)).toEqual(["Product docs"]);
});

// fails if: the Room's list of Collections changes its form for a web from before #758 (strict schema), or the
// Knowledge reading does not say which agent brought each Collection and what the Room requires (#758, #285)
it("the Room's Collections keep their form, and its Knowledge says who brought each and what the Room requires", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { collectionId } = await connectedCollectionInRoom(deps, owner, roomId);
  const session = await signIn(deps, "google", ada);
  const room = toPublicId("room", roomId);

  const listed = await expectJson(
    await app.request(`/rooms/${room}/collections`, { headers: session }),
    200,
    RoomCollectionListResponse,
  );
  const knowledge = await expectJson(
    await app.request(`/rooms/${room}/knowledge`, { headers: session }),
    200,
    RoomKnowledgeResponse,
  );

  expect(listed.collections.map(({ name, connectionKinds }) => ({ name, connectionKinds }))).toEqual([
    { name: "Product docs", connectionKinds: ["notion", "google_drive", "files"] },
  ]);
  expect(knowledge).toEqual({
    brought: [{ collectionId: toPublicId("collection", collectionId), agentIds: [toPublicId("agent", agentId)] }],
    required: [{ collectionId: toPublicId("collection", collectionId), name: "Product docs" }],
  });
});

// fails if: a person who does not read the Room, or one of another workspace, gets its Collections or its Knowledge
it("whoever does not read the Room gets 404 on its Collections, in the workspace and from another one", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId } = await roomWithAgent(deps, ada);
  await connectedCollectionInRoom(deps, owner, roomId);
  const outsider = await signIn(deps, "google", dan);
  await joinWorkspace(deps, outsider, owner.workspaceId, "member");
  await ownerOfNewWorkspace(deps, zed, "Globex");
  const stranger = await signIn(deps, "google", zed);

  for (const session of [outsider, stranger]) {
    for (const path of ["collections", "knowledge"]) {
      const answer = await app.request(`/rooms/${toPublicId("room", roomId)}/${path}`, { headers: session });
      expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
    }
  }
});

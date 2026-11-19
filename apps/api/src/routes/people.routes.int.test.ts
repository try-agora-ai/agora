import {
  DirectMessageListResponse,
  DirectMessagePeopleResponse,
  MembersResponse,
  MeResponse,
  Problem,
  RoomListResponse,
  RoomResponse,
} from "@agora/contracts";
import { joinRoom, makeTestDeps, ownerOfNewWorkspace, personIn, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0137 (#1203): a person's provider photo, copied at their login, is served by the Ágora only to the people of the
// workspace they are active in; anyone else gets 404, as for a person without a photo.

type TestDeps = ReturnType<typeof makeTestDeps>;

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = {
  subject: "google-bea",
  email: "bea@acme.test",
  name: "Bea",
  photo: { bytes: jpeg, contentType: "image/jpeg" },
};
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** Ada owns Acme; Bea, who signed in with Google and a photo, is a member of it; Linus owns Globex. */
async function acme(deps: TestDeps) {
  await signIn(deps, "google", bea);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  return { owner, member, outsider, path: `/people/user_${member.auth.userId}/photo` };
}

// fails if: a colleague does not get the photo's bytes, with the stored type, kept from sniffing and from shared caches
it("a person of the same workspace gets the photo", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, path } = await acme(deps);

  for (const viewer of [owner, member]) {
    const response = await app.request(`${path}?v=1`, { headers: viewer.headers });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("etag")).toBe('"1767225600000"');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpeg);
  }
});

// fails if: the browser reuses a cached photo without asking, so someone who lost access keeps seeing it, or a
// colleague's unchanged photo is sent again in full
it("a cached photo is checked again each time: unchanged for a colleague, 404 once the person was removed", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, path } = await acme(deps);
  const cached = { "if-none-match": '"1767225600000"' };

  const unchanged = await app.request(path, { headers: { ...Object.fromEntries(owner.headers), ...cached } });
  expect(unchanged.status).toBe(304);
  expect(new Uint8Array(await unchanged.arrayBuffer())).toEqual(new Uint8Array());

  await deps.db.$client.query("update workspace_member set status = 'removed', removed_at = now() where user_id = $1", [
    member.auth.userId,
  ]);
  await expectJson(
    await app.request(path, { headers: { ...Object.fromEntries(owner.headers), ...cached } }),
    404,
    Problem,
  );
});

// fails if: a person of another workspace gets the photo, or learns it exists
it("a person of another workspace gets 404, as for a person without a photo", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, outsider, path } = await acme(deps);

  await expectJson(await app.request(path, { headers: outsider.headers }), 404, Problem);
  await expectJson(
    await app.request(`/people/user_${owner.auth.userId}/photo`, { headers: owner.headers }),
    404,
    Problem,
  );
  await expectJson(await app.request("/people/not-an-id/photo", { headers: owner.headers }), 404, Problem);
});

// fails if: the photo is served without a session
it("without a session the photo is not served", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { path } = await acme(deps);

  const response = await app.request(path);

  expect(response.status).toBe(401);
  expect(response.headers.get("content-type")).not.toBe("image/jpeg");
});

// fails if: a surface that shows a person leaves out the version of their photo, or gives one to a person without a photo
it("the people of me, People, direct messages and the Room carry the version of their photo", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member } = await acme(deps);
  const bea = `user_${member.auth.userId}`;
  const version = "1767225600000";
  const { rooms } = await expectJson(await app.request("/rooms", { headers: owner.headers }), 200, RoomListResponse);
  const roomId = rooms[0]?.id ?? "";
  await joinRoom(deps, member.headers, roomId.replace(/^room_/, ""));
  await app.request("/direct-messages", {
    method: "POST",
    headers: { ...Object.fromEntries(owner.headers), "content-type": "application/json" },
    body: JSON.stringify({ userId: bea }),
  });

  const me = await expectJson(await app.request("/me", { headers: member.headers }), 200, MeResponse);
  const ownMe = await expectJson(await app.request("/me", { headers: owner.headers }), 200, MeResponse);
  const people = await expectJson(await app.request("/members", { headers: owner.headers }), 200, MembersResponse);
  const toMessage = await expectJson(
    await app.request("/direct-messages/people", { headers: owner.headers }),
    200,
    DirectMessagePeopleResponse,
  );
  const directs = await expectJson(
    await app.request("/direct-messages", { headers: owner.headers }),
    200,
    DirectMessageListResponse,
  );
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: owner.headers }), 200, RoomResponse);

  expect(me.user.photoVersion).toBe(version);
  expect(ownMe.user.photoVersion).toBeNull();
  expect(people.members.map((person) => [person.name, person.photoVersion])).toEqual([
    ["Ada", null],
    ["Bea", version],
  ]);
  expect(toMessage.people).toEqual([{ id: bea, name: "Bea", photoVersion: version }]);
  expect(directs.directMessages.map((direct) => direct.with)).toEqual([
    { id: bea, name: "Bea", photoVersion: version },
  ]);
  expect(room.members.map((person) => [person.name, person.photoVersion])).toEqual([
    ["Ada", null],
    ["Bea", version],
  ]);
});

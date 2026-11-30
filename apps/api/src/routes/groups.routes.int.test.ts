import { randomUUID } from "node:crypto";
import {
  AgentResponse,
  CollectionGroupsResponse,
  CollectionResponse,
  fromPublicId,
  GroupListResponse,
  GroupRemovalImpactResponse,
  GroupResponse,
  InviteSentResponse,
  MemberResponse,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

async function scenario(app: App, deps: TestDeps) {
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const collection = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "Sales playbook", items: [] }),
    201,
    CollectionResponse,
  );
  const group = await expectJson(
    await send(app, owner.session, "POST", "/groups", { name: "  Sales team " }),
    201,
    GroupResponse,
  );
  return { owner, member, collection, group };
}

const problemOf = async (res: Response, status: number) => (await expectJson(res, status, Problem)).code;

// fails if: an Owner cannot build a group and give it a Collection through the API, or its member does not read it
it("an Owner creates a group, adds a member, grants it a Collection, and the member opens the Collection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection, group } = await scenario(app, deps);
  expect(group.name).toBe("Sales team");

  expect((await send(app, owner.session, "PUT", `/groups/${group.id}/members/${member.userId}`)).status).toBe(204);
  expect((await send(app, owner.session, "PUT", `/collections/${collection.id}/groups/${group.id}`)).status).toBe(204);

  const opened = await app.request(`/collections/${collection.id}`, { headers: member.session });
  expect(opened.status).toBe(200);
  const listed = await expectJson(await app.request("/groups", { headers: owner.session }), 200, GroupListResponse);
  expect(listed.groups.map(({ name, members }) => ({ name, members }))).toEqual([
    { name: "Sales team", members: [{ id: member.userId, name: "Grace" }] },
  ]);
  const access = await expectJson(
    await app.request(`/collections/${collection.id}/groups`, { headers: owner.session }),
    200,
    CollectionGroupsResponse,
  );
  expect(access.grants.map(({ group: one, role, grantedBy }) => ({ one, role, grantedBy }))).toEqual([
    {
      one: { id: group.id, name: "Sales team", memberCount: 1 },
      role: "reader",
      grantedBy: { id: owner.userId, name: "Ada" },
    },
  ]);
  expect(access.groups).toEqual([]);

  expect(
    (
      await send(app, owner.session, "PATCH", `/collections/${collection.id}/groups/${group.id}`, {
        role: "maintainer",
      })
    ).status,
  ).toBe(204);
  expect((await app.request(`/collections/${collection.id}/grants`, { headers: member.session })).status).toBe(200);
});

// fails if: the preview names nobody who loses access, or the removal leaves the member reading the Collection
it("removing a group: the preview names who loses what, and after it the member gets 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection, group } = await scenario(app, deps);
  await send(app, owner.session, "PUT", `/groups/${group.id}/members/${member.userId}`);
  await send(app, owner.session, "PUT", `/collections/${collection.id}/groups/${group.id}`);

  const impact = await expectJson(
    await app.request(`/groups/${group.id}/removal-impact`, { headers: owner.session }),
    200,
    GroupRemovalImpactResponse,
  );
  expect(impact).toEqual({
    people: [
      {
        person: { id: member.userId, name: "Grace" },
        collections: [{ id: collection.id, name: "Sales playbook" }],
        roomCount: 0,
      },
    ],
    roomCount: 0,
  });
  expect((await send(app, owner.session, "DELETE", `/groups/${group.id}`)).status).toBe(204);
  expect((await app.request(`/collections/${collection.id}`, { headers: member.session })).status).toBe(404);
  expect(await problemOf(await send(app, owner.session, "DELETE", `/groups/${group.id}`), 404)).toBe("group_not_found");
});

// fails if: a member manages groups, or a taken name is not answered with its code and the field
it("a member gets 403 on groups; a taken name gets 409 group_name_taken; a renamed group keeps its id", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, group } = await scenario(app, deps);

  const refused = await expectJson(await app.request("/groups", { headers: member.session }), 403, Problem);
  expect([refused.code, refused.title]).toEqual([
    "forbidden",
    "Only Owners and Managers can manage the groups of the workspace",
  ]);
  expect(await problemOf(await send(app, member.session, "POST", "/groups", { name: "Mine" }), 403)).toBe("forbidden");
  expect(
    await problemOf(await send(app, member.session, "PUT", `/groups/${group.id}/members/${member.userId}`), 403),
  ).toBe("forbidden");
  const taken = await expectJson(
    await send(app, owner.session, "POST", "/groups", { name: "SALES TEAM" }),
    409,
    Problem,
  );
  expect([taken.code, taken.title, taken.detail]).toEqual([
    "group_name_taken",
    "The name is taken",
    "name: Another group in this workspace has this name.",
  ]);
  expect((await send(app, owner.session, "POST", "/groups", { name: "" })).status).toBe(400);
  for (const [method, path, body] of [
    ["PATCH", `/groups/${group.id}`, { name: "Mine" }],
    ["GET", `/groups/${group.id}/removal-impact`],
    ["DELETE", `/groups/${group.id}/members/${member.userId}`],
    ["DELETE", `/groups/${group.id}`],
  ] as const) {
    expect(await problemOf(await send(app, member.session, method, path, body), 403)).toBe("forbidden");
  }

  expect((await send(app, owner.session, "PATCH", `/groups/${group.id}`, { name: "Revenue" })).status).toBe(204);
  const listed = await expectJson(await app.request("/groups", { headers: owner.session }), 200, GroupListResponse);
  expect(listed.groups.map(({ id, name }) => ({ id, name }))).toEqual([{ id: group.id, name: "Revenue" }]);
  expect((await send(app, owner.session, "DELETE", `/groups/${group.id}/members/${member.userId}`)).status).toBe(204);
});

// fails if: a person who does not see the Collection learns it exists through its groups, or another workspace reaches them
it("the Collection's groups: 404 for whoever does not see it and for another workspace, 403 for a reader", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection, group } = await scenario(app, deps);
  const globex = await ownerOf(app, deps, linus, "Globex");

  expect(
    await problemOf(await app.request(`/collections/${collection.id}/groups`, { headers: member.session }), 404),
  ).toBe("not_found");
  expect(
    await problemOf(await send(app, member.session, "PUT", `/collections/${collection.id}/groups/${group.id}`), 404),
  ).toBe("not_found");
  const patched = await send(app, member.session, "PATCH", `/collections/${collection.id}/groups/${group.id}`, {
    role: "maintainer",
  });
  expect(await problemOf(patched, 404)).toBe("not_found");
  // Another workspace sees neither: the group, which comes first in the order of locks, answers.
  expect(
    await problemOf(await send(app, globex.session, "DELETE", `/collections/${collection.id}/groups/${group.id}`), 404),
  ).toBe("group_not_found");
  const missing = await expectJson(await send(app, globex.session, "DELETE", `/groups/${group.id}`), 404, Problem);
  expect([missing.code, missing.title]).toEqual(["group_not_found", "The group was not found"]);
  const stranger = await expectJson(
    await send(app, owner.session, "PUT", `/groups/${group.id}/members/${globex.userId}`),
    404,
    Problem,
  );
  expect([stranger.code, stranger.title]).toEqual(["not_found", "Not found"]);

  await send(app, owner.session, "PUT", `/collections/${collection.id}/grants/${member.userId}`);
  expect(
    await problemOf(await app.request(`/collections/${collection.id}/groups`, { headers: member.session }), 403),
  ).toBe("forbidden");
  const theirs = await expectJson(
    await send(app, globex.session, "POST", "/groups", { name: "Ours" }),
    201,
    GroupResponse,
  );
  expect(
    await problemOf(await send(app, owner.session, "PUT", `/collections/${collection.id}/groups/${theirs.id}`), 404),
  ).toBe("group_not_found");
  expect(fromPublicId("group", theirs.id)).toBeDefined();
});

// fails if: a route of groups that suspends or brings back members does not count it, or counts it twice
it("every route of groups that suspends or brings back a Room member records it once", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection, group } = await scenario(app, deps);
  const grant = `/collections/${collection.id}/grants/${member.userId}`;
  await send(app, owner.session, "PUT", grant);
  const room = await expectJson(
    await send(app, owner.session, "POST", "/rooms", { name: "Sales" }),
    201,
    RoomCreatedResponse,
  );
  const add = { eventId: randomUUID(), userId: member.userId };
  await expectJson(await send(app, owner.session, "POST", `/rooms/${room.id}/members`, add), 201, RoomEvent);
  const agent = await expectJson(
    await send(app, owner.session, "POST", "/agents", {
      name: "Sales assistant",
      description: "Sales help",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [collection.id],
    }),
    201,
    AgentResponse,
  );
  const atlas = { eventId: randomUUID(), agentId: agent.id };
  await expectJson(await send(app, owner.session, "POST", `/rooms/${room.id}/agents`, atlas), 201, RoomEvent);
  expect((await send(app, owner.session, "DELETE", grant)).status).toBe(204);

  const onGroup = `/collections/${collection.id}/groups/${group.id}`;
  const inGroup = `/groups/${group.id}/members/${member.userId}`;
  for (const [method, path, body] of [
    ["PUT", inGroup],
    ["PATCH", onGroup, { role: "reader" }],
    ["DELETE", onGroup],
    ["PUT", onGroup],
    ["DELETE", inGroup],
    ["PUT", inGroup],
    ["DELETE", `/groups/${group.id}`],
  ] as const) {
    expect((await send(app, owner.session, method, path, body)).status).toBe(204);
  }

  const status = await expectJson(
    await app.request(`/rooms/${room.id}`, { headers: owner.session }),
    200,
    RoomResponse,
  );
  expect(status.members.find((person) => person.userId === member.userId)?.status).toBe("suspended");
  expect((await counted("agora.room.member.reinstated")).flatMap((metric) => metric.points)).toEqual([
    { attributes: {}, value: 3 },
  ]);
  expect((await counted("agora.room.member.suspended")).flatMap((metric) => metric.points)).toEqual([
    { attributes: {}, value: 4 },
  ]);
});

// fails if: a Manager is refused the groups of the workspace (ADR-0107)
it("a Manager creates a group, puts a person in it, previews and removes it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member } = await scenario(app, deps);
  const named = await send(app, owner.session, "PUT", `/members/${member.userId}/role`, { role: "manager" });
  expect((await expectJson(named, 200, MemberResponse)).role).toBe("manager");

  const group = await expectJson(
    await send(app, member.session, "POST", "/groups", { name: "Managed" }),
    201,
    GroupResponse,
  );
  expect((await send(app, member.session, "PUT", `/groups/${group.id}/members/${owner.userId}`)).status).toBe(204);
  const impact = await expectJson(
    await app.request(`/groups/${group.id}/removal-impact`, { headers: member.session }),
    200,
    GroupRemovalImpactResponse,
  );
  expect(impact).toEqual({ people: [], roomCount: 0 });
  expect((await send(app, member.session, "DELETE", `/groups/${group.id}`)).status).toBe(204);
});

// fails if: POST /collections drops the groups chosen, lets a member outside them read it, or takes another
// workspace's group (#1409)
it("a Collection created for a group or a person is read by them, not found by others, and refuses foreign ones", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, group } = await scenario(app, deps);
  const outsider = await memberOf(app, deps, owner.session, {
    subject: "google-alan",
    email: "alan@acme.test",
    name: "Alan",
  });
  expect((await send(app, owner.session, "PUT", `/groups/${group.id}/members/${member.userId}`)).status).toBe(204);

  const restricted = await expectJson(
    await send(app, owner.session, "POST", "/collections", {
      name: "Sales notes",
      items: [],
      audience: "restricted",
      groupIds: [group.id],
    }),
    201,
    CollectionResponse,
  );
  expect(restricted.audience).toBe("restricted");
  const groups = await expectJson(
    await app.request(`/collections/${restricted.id}/groups`, { headers: owner.session }),
    200,
    CollectionGroupsResponse,
  );
  expect(groups.grants.map((grant) => [grant.group.name, grant.role])).toEqual([["Sales team", "reader"]]);
  expect((await app.request(`/collections/${restricted.id}`, { headers: member.session })).status).toBe(200);
  expect(await problemOf(await app.request(`/collections/${restricted.id}`, { headers: outsider.session }), 404)).toBe(
    "not_found",
  );

  const globex = await ownerOf(app, deps, linus, "Globex");
  const theirs = await expectJson(
    await send(app, globex.session, "POST", "/groups", { name: "Ops" }),
    201,
    GroupResponse,
  );
  const foreign = await send(app, owner.session, "POST", "/collections", {
    name: "Ops notes",
    items: [],
    groupIds: [theirs.id],
  });
  expect(await problemOf(foreign, 404)).toBe("group_not_found");
  const person = await expectJson(
    await send(app, owner.session, "POST", "/collections", {
      name: "Outsider notes",
      items: [],
      userIds: [outsider.userId],
    }),
    201,
    CollectionResponse,
  );
  expect((await app.request(`/collections/${person.id}`, { headers: outsider.session })).status).toBe(200);
  const stranger = await send(app, owner.session, "POST", "/collections", {
    name: "Ops notes",
    items: [],
    userIds: [globex.userId],
  });
  expect(await problemOf(stranger, 404)).toBe("not_found");
  const open = await send(app, owner.session, "POST", "/collections", {
    name: "Ops notes",
    items: [],
    audience: "open",
    groupIds: [group.id],
  });
  expect(await problemOf(open, 400)).toBe("validation_failed");
});

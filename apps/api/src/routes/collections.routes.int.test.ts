import { randomUUID } from "node:crypto";
import {
  AgentResponse,
  CollectionAgentsResponse,
  CollectionAudienceImpactResponse,
  CollectionGrantListResponse,
  CollectionListResponse,
  CollectionPeopleResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  DataSourceListResponse,
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  NodeListResponse,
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
import { bringInOverHttp } from "../testing/room-knowledge.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const mary = { subject: "google-mary", email: "mary@acme.test", name: "Mary" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id, workspaceId: fromPublicId("workspace", workspace.id) ?? "" };
}

/** The Owner invites `account`, who joins as a member. */
async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

/** An Owner with a member and a Drive holding a folder, and the Collection "Sales" made of that folder. */
async function scenario(app: App, deps: TestDeps) {
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const drive = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Drive", kind: "google_drive" });
  deps.libraryIndex.addNode(drive, { id: "folder-sales", title: "Sales", kind: "folder" });
  const dataSourceId = `datasource_${drive}`;
  const collection = await expectJson(
    await send(app, owner.session, "POST", "/collections", {
      name: "Sales playbook",
      items: [{ dataSourceId, nodeId: "folder-sales" }],
    }),
    201,
    CollectionResponse,
  );
  return { owner, member, dataSourceId, collection };
}

// fails if: a member without a grant opens the Collection, or one with a grant gets 404, or the revocation is ignored
it("a member without a grant gets 404; with a grant they list and open it; once revoked, 404 again", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}`;
  const grant = `${path}/grants/${member.userId}`;

  expect((await expectJson(await app.request(path, { headers: member.session }), 404, Problem)).code).toBe("not_found");

  expect((await send(app, owner.session, "PUT", grant)).status).toBe(204);
  const opened = await expectJson(await app.request(path, { headers: member.session }), 200, CollectionResponse);
  expect({ name: opened.name, canManage: opened.canManage, items: opened.items.map((item) => item.title) }).toEqual({
    name: "Sales playbook",
    canManage: false,
    items: ["Sales"],
  });
  const listed = await expectJson(
    await app.request("/collections", { headers: member.session }),
    200,
    CollectionListResponse,
  );
  expect({ names: listed.collections.map((c) => c.name), canCreate: listed.canCreate }).toEqual({
    names: ["Company", "Sales playbook"],
    canCreate: false,
  });

  expect((await send(app, owner.session, "DELETE", grant)).status).toBe(204);
  await expectJson(await app.request(path, { headers: member.session }), 404, Problem);
});

// fails if: the list leaves out, for an Owner, how many people have access and how many Rooms the Collection is in,
// or tells them to a member (#285)
it("the list tells an Owner who has access and the Rooms of each Collection, and a member neither", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  expect((await send(app, owner.session, "PUT", `/collections/${collection.id}/grants/${member.userId}`)).status).toBe(
    204,
  );
  const room = await expectJson(
    await send(app, owner.session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const linked = await bringInOverHttp(app, owner.session, room.id, [collection.id]);
  expect(linked.status).toBe(201);

  const forOwner = await expectJson(
    await app.request("/collections", { headers: owner.session }),
    200,
    CollectionListResponse,
  );
  const forMember = await expectJson(
    await app.request("/collections", { headers: member.session }),
    200,
    CollectionListResponse,
  );
  const counts = (list: CollectionListResponse) =>
    list.collections.map((c) => ({ name: c.name, peopleWithAccess: c.peopleWithAccess, roomCount: c.roomCount }));
  expect(counts(forOwner)).toEqual([
    { name: "Company", peopleWithAccess: 0, roomCount: 0 },
    { name: "Sales playbook", peopleWithAccess: 1, roomCount: 1 },
  ]);
  expect(counts(forMember)).toEqual([
    { name: "Company", peopleWithAccess: null, roomCount: null },
    { name: "Sales playbook", peopleWithAccess: null, roomCount: null },
  ]);
});

// fails if: a member's attempt to create, rename, change items, grant or browse is not answered with 403
it("a member is refused with 403 when creating, changing or granting a Collection they see, and when browsing", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, dataSourceId, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}`;
  expect((await send(app, owner.session, "PUT", `${path}/grants/${member.userId}`)).status).toBe(204);

  const attempts = [
    send(app, member.session, "POST", "/collections", { name: "Mine", items: [] }),
    send(app, member.session, "PATCH", path, { name: "Renamed" }),
    send(app, member.session, "PUT", `${path}/items`, { items: [{ dataSourceId }] }),
    send(app, member.session, "PUT", `${path}/grants/${owner.userId}`),
    send(app, member.session, "GET", `${path}/grants`),
    send(app, member.session, "DELETE", path),
    send(app, member.session, "GET", "/library/data-sources"),
    send(app, member.session, "GET", `/library/data-sources/${dataSourceId}/nodes`),
  ];
  for (const response of await Promise.all(attempts)) {
    expect((await expectJson(response, 403, Problem)).code).toBe("forbidden");
  }
});

// fails if: a member tells a node that exists from one that does not by the answer to changing the items
it("a member changing the items gets the same answer for a node that exists and for one that does not", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, dataSourceId, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}/items`;
  const existing = { items: [{ dataSourceId, nodeId: "folder-sales" }] };
  const unknown = { items: [{ dataSourceId, nodeId: "node-nobody-has" }] };

  const codes = async () =>
    Promise.all(
      [existing, unknown].map(async (body) => {
        const response = await send(app, member.session, "PUT", path, body);
        return [response.status, (await expectJson(response, response.status, Problem)).code];
      }),
    );
  const unseen = await codes();
  expect((await send(app, owner.session, "PUT", `/collections/${collection.id}/grants/${member.userId}`)).status).toBe(
    204,
  );

  expect({ unseen, seen: await codes() }).toEqual({
    unseen: [
      [404, "not_found"],
      [404, "not_found"],
    ],
    seen: [
      [403, "forbidden"],
      [403, "forbidden"],
    ],
  });
});

// fails if: the Owner's changes do not answer with their status, or an error code is not the contract's
it("an Owner renames, changes the items, lists the grants and removes, each with its status and code", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, dataSourceId, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}`;

  expect((await send(app, owner.session, "PATCH", path, { name: "Sales" })).status).toBe(204);
  const unknownNode = await send(app, owner.session, "PUT", `${path}/items`, {
    items: [{ dataSourceId, nodeId: "nobody-knows" }],
  });
  expect((await expectJson(unknownNode, 400, Problem)).code).toBe("node_not_found");
  const unknownSource = await send(app, owner.session, "PUT", `${path}/items`, {
    items: [{ dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" }],
  });
  expect((await expectJson(unknownSource, 400, Problem)).code).toBe("data_source_not_found");
  expect((await send(app, owner.session, "PUT", `${path}/items`, { items: [{ dataSourceId }] })).status).toBe(204);
  expect((await send(app, owner.session, "PUT", `${path}/grants/${member.userId}`)).status).toBe(204);

  const read = await expectJson(await app.request(path, { headers: owner.session }), 200, CollectionResponse);
  expect({ name: read.name, items: read.items }).toEqual({
    name: "Sales",
    items: [{ dataSourceId, nodeId: null, title: "Drive", nodeKind: null, inCollectionFolder: false }],
  });
  const grants = await expectJson(
    await app.request(`${path}/grants`, { headers: owner.session }),
    200,
    CollectionGrantListResponse,
  );
  expect(grants.grants.map((grant) => [grant.person.name, grant.grantedBy.name])).toEqual([["Grace", "Ada"]]);
  const taken = await send(app, owner.session, "POST", "/collections", { name: "SALES", items: [] });
  expect((await expectJson(taken, 409, Problem)).code).toBe("collection_name_taken");

  expect((await send(app, owner.session, "DELETE", path)).status).toBe(204);
  await expectJson(await app.request(path, { headers: owner.session }), 404, Problem);
  await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "Sales", items: [] }),
    201,
    CollectionResponse,
  );
});

// fails if: the tree routes do not give the Core's data sources and children, or an unknown data source is not 404
it("an Owner browses the data sources and the children of a node", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, dataSourceId } = await scenario(app, deps);

  const sources = await expectJson(
    await app.request("/library/data-sources", { headers: owner.session }),
    200,
    DataSourceListResponse,
  );
  const nodes = await expectJson(
    await app.request(`/library/data-sources/${dataSourceId}/nodes`, { headers: owner.session }),
    200,
    NodeListResponse,
  );
  const unknown = await app.request("/library/data-sources/datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4/nodes", {
    headers: owner.session,
  });

  expect(sources).toEqual({ dataSources: [{ id: dataSourceId, name: "Drive", kind: "google_drive" }] });
  expect(nodes).toEqual({
    nodes: [{ id: "folder-sales", title: "Sales", kind: "folder", hasChildren: false }],
    nextCursor: null,
  });
  expect((await expectJson(unknown, 404, Problem)).code).toBe("not_found");
});

// fails if: a person of another workspace opens, changes or grants access to the Collection
it("a person of another workspace gets 404 for the Collection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { collection } = await scenario(app, deps);
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const path = `/collections/${collection.id}`;

  const attempts = [
    send(app, outsider.session, "GET", path),
    send(app, outsider.session, "PATCH", path, { name: "Taken" }),
    send(app, outsider.session, "PUT", `${path}/grants/${outsider.userId}`),
    send(app, outsider.session, "DELETE", path),
  ];
  for (const response of await Promise.all(attempts)) {
    expect((await expectJson(response, 404, Problem)).code).toBe("not_found");
  }
  const listed = await expectJson(
    await app.request("/collections", { headers: outsider.session }),
    200,
    CollectionListResponse,
  );
  expect(listed.collections.map(({ name }) => name)).toEqual(["Company"]);
});

// fails if: a Collection's Used by names a Room to someone who is not its member, leaves out the agent that knows it
// (#758), or answers anything but 404 to a member without access or a person of another workspace (#429)
it("Used by of a Collection names the Rooms the person is in and the agents that know it; without access, 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}/rooms`;
  const room = await expectJson(
    await send(app, owner.session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const linked = await bringInOverHttp(app, owner.session, room.id, [collection.id]);
  expect(linked.status).toBe(201);

  const forOwner = await expectJson(await app.request(path, { headers: owner.session }), 200, CollectionRoomsResponse);
  const keeper = { id: expect.stringMatching(/^agent_/), name: expect.stringMatching(/^Keeper /) };
  // #758: the agents in a reading of their own, so `/rooms` keeps its form for a web from before it.
  const agentsPath = `/collections/${collection.id}/agents`;
  expect(forOwner).toEqual({ rooms: [{ id: room.id, name: "Launch" }], otherRooms: 0 });
  expect(
    await expectJson(await app.request(agentsPath, { headers: owner.session }), 200, CollectionAgentsResponse),
  ).toEqual({ agents: [keeper], otherAgents: 0 });
  expect((await expectJson(await app.request(path, { headers: member.session }), 404, Problem)).code).toBe("not_found");

  expect((await send(app, owner.session, "PUT", `/collections/${collection.id}/grants/${member.userId}`)).status).toBe(
    204,
  );
  const forMember = await expectJson(
    await app.request(path, { headers: member.session }),
    200,
    CollectionRoomsResponse,
  );
  expect(forMember).toEqual({ rooms: [], otherRooms: 1 });
  expect(
    await expectJson(await app.request(agentsPath, { headers: member.session }), 200, CollectionAgentsResponse),
  ).toEqual({ agents: [keeper], otherAgents: 0 });

  const outsider = await ownerOf(app, deps, linus, "Globex");
  for (const each of [path, agentsPath]) {
    expect((await expectJson(await app.request(each, { headers: outsider.session }), 404, Problem)).code).toBe(
      "not_found",
    );
  }
});

// #754 (ADR-0082): a Collection agents know is not removed either.

// fails if: the refusal to remove a Collection in use does not say how many Rooms and agents hold it, or counts one
// that holds none
it.each([
  // ADR-0082: a Room has the Collection through an agent that knows it, so it is in no Room an agent did not bring it to.
  { rooms: 2, agents: 2, detail: "It is linked to 2 Rooms and known by 2 agents. Take it out of them first." },
  { rooms: 0, agents: 1, detail: "It is known by 1 agent. Take it out of them first." },
  { rooms: 1, agents: 2, detail: "It is linked to 1 Room and known by 2 agents. Take it out of them first." },
])(
  "removing a Collection in $rooms Rooms that $agents agents know answers 409 saying so",
  async ({ rooms, agents, detail }) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const owner = await ownerOf(app, deps, ada, "Acme");
    const drive = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Drive", kind: "google_drive" });
    const collection = await expectJson(
      await send(app, owner.session, "POST", "/collections", {
        name: "Sales playbook",
        items: [{ dataSourceId: `datasource_${drive}` }],
      }),
      201,
      CollectionResponse,
    );
    const agentIds: string[] = [];
    for (let n = 0; n < agents; n += 1) {
      const agent = await expectJson(
        await send(app, owner.session, "POST", "/agents", {
          name: `Agent ${n}`,
          description: "",
          instructions: "Be brief.",
          model: "test-small",
          collectionIds: [collection.id],
        }),
        201,
        AgentResponse,
      );
      agentIds.push(agent.id);
    }
    // Room n has the Collection through agent n.
    for (let n = 0; n < rooms; n += 1) {
      const room = await expectJson(
        await send(app, owner.session, "POST", "/rooms", { name: `Room ${n}` }),
        201,
        RoomCreatedResponse,
      );
      const added = await send(app, owner.session, "POST", `/rooms/${room.id}/agents`, {
        eventId: randomUUID(),
        agentId: agentIds[n],
      });
      expect(added.status).toBe(201);
    }

    const refused = await expectJson(
      await send(app, owner.session, "DELETE", `/collections/${collection.id}`),
      409,
      Problem,
    );

    expect([refused.code, refused.detail, refused.roomCount, refused.agentCount]).toEqual([
      "collection_in_use",
      detail,
      rooms > 0 ? rooms : undefined,
      agents > 0 ? agents : undefined,
    ]);
  },
);

// fails if: maintaining a Collection cannot list candidates without workspace administration, or leaks across Collections
it("a maintainer lists people through their Collection and edits it while global membership administration stays forbidden", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}`;
  expect(
    (await send(app, owner.session, "PATCH", `${path}/grants/${member.userId}`, { role: "maintainer" })).status,
  ).toBe(204);
  expect((await app.request("/members", { headers: member.session })).status).toBe(403);
  const people = await app.request(`${path}/people`, { headers: member.session });
  expect(people.status).toBe(200);
  const body = await expectJson(people, 200, CollectionPeopleResponse);
  expect(body.people.map((person: { name: string }) => person.name)).toEqual(["Ada", "Grace"]);
  expect((await send(app, member.session, "PATCH", path, { name: "Sales", description: "Our playbook" })).status).toBe(
    204,
  );
  const opened = await expectJson(await app.request(path, { headers: member.session }), 200, CollectionResponse);
  expect(opened).toMatchObject({
    name: "Sales",
    description: "Our playbook",
    canManage: true,
    canManageContent: false,
  });
  const foreign = await ownerOf(app, deps, linus, "Globex");
  const denied = await expectJson(await app.request(`${path}/people`, { headers: foreign.session }), 404, Problem);
  expect(denied.code).toBe("not_found");
});

// fails if: creation, detail or list replaces either audience, drops its description, or exposes another workspace
it.each(["open", "restricted"] as const)(
  "the %s audience is preserved in creation, detail and list bodies",
  async (audience) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const owner = await ownerOf(app, deps, ada, "Acme");
    const member = await memberOf(app, deps, owner.session, grace);
    const foreign = await ownerOf(app, deps, linus, "Globex");
    const created = await expectJson(
      await send(app, owner.session, "POST", "/collections", {
        name: "People policies",
        description: "Policies for our workspace",
        audience,
        items: [],
      }),
      201,
      CollectionResponse,
    );
    const expected = {
      id: created.id,
      name: "People policies",
      description: "Policies for our workspace",
      audience,
      items: [],
      createdAt: expect.any(String),
      canManage: true,
      canManageContent: true,
      isCompany: false,
      maintainers: [],
    };
    expect(created).toEqual(expected);
    const path = `/collections/${created.id}`;
    expect(await expectJson(await app.request(path, { headers: owner.session }), 200, CollectionResponse)).toEqual(
      expected,
    );
    const listed = await expectJson(
      await app.request("/collections", { headers: owner.session }),
      200,
      CollectionListResponse,
    );
    expect({ ...listed, collections: listed.collections.filter(({ name }) => name !== "Company") }).toEqual({
      collections: [{ ...expected, peopleWithAccess: 0, roomCount: 0 }],
      canCreate: true,
    });
    const visible = await app.request(path, { headers: member.session });
    if (audience === "open") {
      expect(await expectJson(visible, 200, CollectionResponse)).toEqual({
        ...expected,
        canManage: false,
        canManageContent: false,
      });
    } else {
      expect(await expectJson(visible, 404, Problem)).toEqual({
        type: "about:blank",
        status: 404,
        code: "not_found",
        title: "Not found",
        requestId: expect.any(String),
      });
    }
    expect(await expectJson(await app.request(path, { headers: foreign.session }), 404, Problem)).toEqual({
      type: "about:blank",
      status: 404,
      code: "not_found",
      title: "Not found",
      requestId: expect.any(String),
    });
  },
);

// fails if: PATCH hides a domain refusal, reveals another workspace, or omits the explanation of visible-but-forbidden
it("changing a grant returns complete not-found and forbidden bodies without changing access", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const foreign = await ownerOf(app, deps, linus, "Globex");
  const path = `/collections/${collection.id}`;
  const grant = `${path}/grants/${member.userId}`;
  for (const [session, deniedPath] of [
    [member.session, grant],
    [foreign.session, grant],
    [owner.session, `${path}/grants/${foreign.userId}`],
    [owner.session, `/collections/collection_${randomUUID()}/grants/${member.userId}`],
  ] as const) {
    expect(
      await expectJson(await send(app, session, "PATCH", deniedPath, { role: "maintainer" }), 404, Problem),
    ).toEqual({
      type: "about:blank",
      status: 404,
      code: "not_found",
      title: "Not found",
      requestId: expect.any(String),
    });
  }
  expect((await send(app, owner.session, "PUT", grant)).status).toBe(204);
  expect(
    await expectJson(await send(app, member.session, "PATCH", grant, { role: "maintainer" }), 403, Problem),
  ).toEqual({
    type: "about:blank",
    status: 403,
    code: "forbidden",
    title: "You cannot manage this Collection",
    detail: "Ask an Owner of the workspace.",
    requestId: expect.any(String),
  });
  const grants = await expectJson(
    await app.request(`${path}/grants`, { headers: owner.session }),
    200,
    CollectionGrantListResponse,
  );
  expect(grants.grants.map(({ person, role }) => ({ person, role }))).toEqual([
    { person: { id: member.userId, name: "Grace" }, role: "reader" },
  ]);
});

// fails if: PATCH changes or repeats a role incorrectly, maps every grant to one role, or counts role changes as new access
it("PATCH grants and changes Reader and Maintainer roles with empty 204 bodies and one active-grant increment", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const path = `/collections/${collection.id}`;
  const grant = `${path}/grants/${member.userId}`;
  for (const role of ["reader", "reader", "maintainer", "maintainer", "reader"] as const) {
    const response = await send(app, owner.session, "PATCH", grant, { role });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const grants = await expectJson(
      await app.request(`${path}/grants`, { headers: owner.session }),
      200,
      CollectionGrantListResponse,
    );
    expect(grants).toEqual({
      grants: [
        {
          person: { id: member.userId, name: "Grace" },
          grantedBy: { id: owner.userId, name: "Ada" },
          grantedAt: expect.any(String),
          role,
        },
      ],
    });
    const opened = await expectJson(await app.request(path, { headers: member.session }), 200, CollectionResponse);
    expect(opened.canManage).toBe(role === "maintainer");
    expect(opened.maintainers).toEqual(role === "maintainer" ? [{ id: member.userId, name: "Grace" }] : []);
    expect((await counted("agora.library.grant.active")).flatMap((metric) => metric.points)).toEqual([
      { attributes: {}, value: 1 },
    ]);
  }
});

// fails if: PATCH restores access without reporting the reinstated member or repeats the grant and return metrics
it("PATCH restores a suspended Room member and records exactly one return", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, member, collection } = await scenario(app, deps);
  const grant = `/collections/${collection.id}/grants/${member.userId}`;
  expect((await send(app, owner.session, "PUT", grant)).status).toBe(204);
  const room = await expectJson(
    await send(app, owner.session, "POST", "/rooms", { name: "Sales" }),
    201,
    RoomCreatedResponse,
  );
  await expectJson(
    await send(app, owner.session, "POST", `/rooms/${room.id}/members`, {
      eventId: randomUUID(),
      userId: member.userId,
    }),
    201,
    RoomEvent,
  );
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
  await expectJson(
    await send(app, owner.session, "POST", `/rooms/${room.id}/agents`, {
      eventId: randomUUID(),
      agentId: agent.id,
    }),
    201,
    RoomEvent,
  );
  expect((await send(app, owner.session, "DELETE", grant)).status).toBe(204);
  const suspended = await expectJson(
    await app.request(`/rooms/${room.id}`, { headers: owner.session }),
    200,
    RoomResponse,
  );
  expect(suspended.members.find((person) => person.userId === member.userId)?.status).toBe("suspended");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await send(app, owner.session, "PATCH", grant, { role: "reader" });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const restored = await expectJson(
      await app.request(`/rooms/${room.id}`, { headers: member.session }),
      200,
      RoomResponse,
    );
    expect(restored.members.find((person) => person.userId === member.userId)?.status).toBe("active");
    expect((await counted("agora.room.member.reinstated")).flatMap((metric) => metric.points)).toEqual([
      { attributes: {}, value: 1 },
    ]);
    expect((await counted("agora.room.member.suspended")).flatMap((metric) => metric.points)).toEqual([
      { attributes: {}, value: 1 },
    ]);
    expect((await counted("agora.library.grant.active")).flatMap((metric) => metric.points)).toEqual([
      { attributes: {}, value: 1 },
    ]);
  }
});

// fails if: a legacy creation without metadata becomes open, loses its empty description or needs client-side defaults
it("the server applies restricted audience and empty description to a legacy creation", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { member, collection } = await scenario(app, deps);
  expect(collection).toMatchObject({
    audience: "restricted",
    description: "",
    maintainers: [],
    canManageContent: true,
  });
  expect(
    await expectJson(await app.request(`/collections/${collection.id}`, { headers: member.session }), 404, Problem),
  ).toEqual({
    type: "about:blank",
    status: 404,
    code: "not_found",
    title: "Not found",
    requestId: expect.any(String),
  });
});

// fails if: a real signup/retry omits or duplicates Company, a newly invited member cannot read it, or another workspace can
it("signup creates one open Company for the workspace and newly invited members read it through the current API", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const retry = await send(app, owner.session, "POST", "/workspaces", { name: "Acme" });
  expect(retry.status).toBe(409);
  const member = await memberOf(app, deps, owner.session, grace);
  const foreign = await ownerOf(app, deps, linus, "Globex");
  const listed = await expectJson(
    await app.request("/collections", { headers: member.session }),
    200,
    CollectionListResponse,
  );
  expect(listed).toEqual({
    canCreate: false,
    collections: [
      {
        id: expect.stringMatching(/^collection_/),
        name: "Company",
        description: "",
        audience: "open",
        items: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        canManage: false,
        canManageContent: false,
        isCompany: true,
        maintainers: [],
        peopleWithAccess: null,
        roomCount: null,
      },
    ],
  });
  const company = listed.collections[0];
  if (!company) throw new Error("Company was not created");
  const path = `/collections/${company.id}`;
  const opened = await expectJson(await app.request(path, { headers: member.session }), 200, CollectionResponse);
  expect(opened).toMatchObject({ id: company.id, name: "Company", audience: "open", canManage: false });
  await expectJson(await app.request(path, { headers: foreign.session }), 404, Problem);
});

// fails if: the API renames or removes the Company, refuses a description edit, answers without the problem's code and
// status, or treats another Collection as the Company
it("the Company refuses a new name and removal with 409 while its description and other Collections change", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, collection } = await scenario(app, deps);
  const listed = await expectJson(
    await app.request("/collections", { headers: owner.session }),
    200,
    CollectionListResponse,
  );
  const company = listed.collections.find(({ name }) => name === "Company");
  if (!company) throw new Error("Company was not created");
  expect(listed.collections.map(({ name, isCompany }) => ({ name, isCompany }))).toEqual([
    { name: "Company", isCompany: true },
    { name: "Sales playbook", isCompany: false },
  ]);
  const path = `/collections/${company.id}`;
  const renamed = await send(app, owner.session, "PATCH", path, { name: "Everyone" });
  expect(await expectJson(renamed, 409, Problem)).toMatchObject({
    status: 409,
    code: "company_collection_fixed",
    title: "The Company stays as it is",
    detail: "The Company is open to everyone in the workspace; it cannot be restricted, renamed or removed.",
  });
  expect((await expectJson(await send(app, owner.session, "DELETE", path), 409, Problem)).code).toBe(
    "company_collection_fixed",
  );
  const restrict = { audience: "restricted", keepUserIds: [], removeUserIds: [] };
  expect(
    (await expectJson(await send(app, owner.session, "PUT", `${path}/audience`, restrict), 409, Problem)).code,
  ).toBe("company_collection_fixed");
  const impact = await app.request(`${path}/audience-impact`, { headers: owner.session });
  expect((await expectJson(impact, 409, Problem)).code).toBe("company_collection_fixed");
  const described = await send(app, owner.session, "PATCH", path, { name: "Company", description: "For everyone" });
  expect(described.status).toBe(204);
  expect(await expectJson(await app.request(path, { headers: owner.session }), 200, CollectionResponse)).toMatchObject({
    name: "Company",
    description: "For everyone",
    isCompany: true,
  });
  const other = `/collections/${collection.id}`;
  expect((await app.request(`${other}/audience-impact`, { headers: owner.session })).status).toBe(200);
  expect((await send(app, owner.session, "PATCH", other, { name: "Sales" })).status).toBe(204);
  expect((await send(app, owner.session, "DELETE", other)).status).toBe(204);
});

// fails if: the audience routes skip the impact, keep a removed reader, give no grant to a kept one, or count the
// grants and Room changes wrongly (ADR-0104)
it("an Owner reads the impact, restricts an open Collection with confirmation and opens it again", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const removed = await memberOf(app, deps, owner.session, grace);
  const kept = await memberOf(app, deps, owner.session, mary);
  const collection = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "People policies", audience: "open", items: [] }),
    201,
    CollectionResponse,
  );
  const room = await expectJson(
    await send(app, owner.session, "POST", "/rooms", { name: "HR" }),
    201,
    RoomCreatedResponse,
  );
  for (const person of [removed, kept]) {
    const added = await send(app, owner.session, "POST", `/rooms/${room.id}/members`, {
      eventId: randomUUID(),
      userId: person.userId,
    });
    await expectJson(added, 201, RoomEvent);
  }
  const agent = await expectJson(
    await send(app, owner.session, "POST", "/agents", {
      name: "Iris",
      description: "HR help",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [collection.id],
    }),
    201,
    AgentResponse,
  );
  const placed = await send(app, owner.session, "POST", `/rooms/${room.id}/agents`, {
    eventId: randomUUID(),
    agentId: agent.id,
  });
  await expectJson(placed, 201, RoomEvent);
  const path = `/collections/${collection.id}`;

  const impact = await expectJson(
    await app.request(`${path}/audience-impact`, { headers: owner.session }),
    200,
    CollectionAudienceImpactResponse,
  );
  const hr = [{ id: room.id, name: "HR" }];
  expect(impact).toEqual({
    people: [
      { id: removed.userId, name: "Grace", rooms: hr, otherRooms: 0 },
      { id: kept.userId, name: "Mary", rooms: hr, otherRooms: 0 },
    ],
    agents: [{ id: agent.id, name: "Iris" }],
  });
  const restrict = { audience: "restricted", keepUserIds: [kept.userId], removeUserIds: [removed.userId] };
  const restricted = await send(app, owner.session, "PUT", `${path}/audience`, restrict);
  expect(restricted.status).toBe(204);
  expect(await restricted.text()).toBe("");
  expect((await app.request(path, { headers: removed.session })).status).toBe(404);
  expect((await expectJson(await app.request(path, { headers: kept.session }), 200, CollectionResponse)).audience).toBe(
    "restricted",
  );
  const grants = await expectJson(
    await app.request(`${path}/grants`, { headers: owner.session }),
    200,
    CollectionGrantListResponse,
  );
  expect(grants.grants.map((grant) => [grant.person.id, grant.role])).toEqual([[kept.userId, "reader"]]);
  expect((await send(app, owner.session, "PUT", `${path}/audience`, restrict)).status).toBe(204);
  const points = async (name: string) => (await counted(name)).flatMap((metric) => metric.points);
  expect(await points("agora.library.grant.active")).toEqual([{ attributes: {}, value: 1 }]);
  expect(await points("agora.room.member.suspended")).toEqual([{ attributes: {}, value: 1 }]);

  expect((await send(app, owner.session, "PUT", `${path}/audience`, { audience: "open" })).status).toBe(204);
  expect(
    await expectJson(await app.request(path, { headers: removed.session }), 200, CollectionResponse),
  ).toMatchObject({ audience: "open" });
  const back = await expectJson(await app.request(`/rooms/${room.id}`, { headers: owner.session }), 200, RoomResponse);
  expect(back.members.find((person) => person.userId === removed.userId)?.status).toBe("active");
  expect(await points("agora.room.member.reinstated")).toEqual([{ attributes: {}, value: 1 }]);
});

// fails if: an unconfirmed loss, a reader, another workspace or a malformed body is not refused with its problem
it("the audience routes refuse an unconfirmed loss with 409, a reader with 403, another workspace with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const foreign = await ownerOf(app, deps, linus, "Globex");
  const collection = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "People policies", audience: "open", items: [] }),
    201,
    CollectionResponse,
  );
  const path = `/collections/${collection.id}`;
  const unconfirmed = { audience: "restricted", keepUserIds: [], removeUserIds: [] };

  const refused = await expectJson(
    await send(app, owner.session, "PUT", `${path}/audience`, unconfirmed),
    409,
    Problem,
  );
  expect(refused).toMatchObject({
    code: "audience_impact_changed",
    title: "Who reads this Collection changed",
    detail: "Review who loses access again before restricting it.",
  });
  expect(
    (await expectJson(await app.request(path, { headers: member.session }), 200, CollectionResponse)).audience,
  ).toBe("open");
  const forbidden = await send(app, member.session, "PUT", `${path}/audience`, { audience: "open" });
  expect((await expectJson(forbidden, 403, Problem)).code).toBe("forbidden");
  const impact = await app.request(`${path}/audience-impact`, { headers: member.session });
  expect((await expectJson(impact, 403, Problem)).code).toBe("forbidden");
  const elsewhere = await send(app, foreign.session, "PUT", `${path}/audience`, unconfirmed);
  expect((await expectJson(elsewhere, 404, Problem)).code).toBe("not_found");
  const elsewhereImpact = await app.request(`${path}/audience-impact`, { headers: foreign.session });
  expect((await expectJson(elsewhereImpact, 404, Problem)).code).toBe("not_found");
  const malformed = await send(app, owner.session, "PUT", `${path}/audience`, { audience: "restricted" });
  expect((await expectJson(malformed, 400, Problem)).code).toBe("validation_failed");
});

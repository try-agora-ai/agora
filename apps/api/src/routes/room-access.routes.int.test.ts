import {
  AccessRequestResponse,
  CollectionResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCandidatesResponse,
  RoomCreatedResponse,
  RoomEvent,
  WorkspaceResponse,
} from "@agora/contracts";
import { createLogMailer } from "@agora/domain";
import { holdingPerson, joinWorkspace, makeTestDeps, signIn, startAndWait } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #303: the entry refused to whoever lacks a Collection of the Room, and the request of access to the Owners.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json(session), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function userIdOf(app: App, session: Headers): Promise<string> {
  return (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;
}

/**
 * Ada owns Acme and the Collection Sales playbook, linked to Launch, whose admin Bea has a grant to it. Cal is in Acme
 * without any grant; Zed owns Globex.
 */
async function scenario(app: App, deps: TestDeps) {
  const adaSession = await signIn(deps, "google", ada);
  const acme = await expectJson(
    await send(app, adaSession, "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );
  const memberOfAcme = async (account: typeof ada) => {
    const session = await signIn(deps, "google", account);
    await joinWorkspace(deps, session, fromPublicId("workspace", acme.id) ?? "", "member");
    return { session, userId: await userIdOf(app, session) };
  };
  const admin = await memberOfAcme(bea);
  const person = await memberOfAcme(cal);
  const collection = await expectJson(
    await send(app, adaSession, "POST", "/collections", { name: "Sales playbook", items: [] }),
    201,
    CollectionResponse,
  );
  expect((await send(app, adaSession, "PUT", `/collections/${collection.id}/grants/${admin.userId}`)).status).toBe(204);
  const room = await expectJson(
    await send(app, admin.session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const linked = await send(app, admin.session, "POST", `/rooms/${room.id}/collections`, {
    eventId: nextEventId(),
    collectionId: collection.id,
  });
  expect(linked.status).toBe(201);
  const outsider = await signIn(deps, "google", zed);
  expect((await send(app, outsider, "POST", "/workspaces", { name: "Globex" })).status).toBe(201);
  return {
    ada: adaSession,
    admin,
    person,
    outsider,
    roomId: room.id,
    collectionId: collection.id,
    workspaceId: acme.id,
  };
}

const salesPlaybook = (collectionId: string) => [{ collectionId, name: "Sales playbook" }];

// fails if: adding a person without a grant to the Room's Collection is not a 409 missing_access naming it, by its
// public id, or the person is in the Room after it
it("adding a person without a grant to the Room's Collection answers 409 missing_access with the Collection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { admin, person, roomId, collectionId } = await scenario(app, deps);

  const res = await send(app, admin.session, "POST", `/rooms/${roomId}/members`, {
    eventId: nextEventId(),
    userId: person.userId,
  });

  const body = await expectJson(res, 409, Problem);
  expect(body).toMatchObject({ code: "missing_access", collections: salesPlaybook(collectionId) });
  expect((await app.request(`/rooms/${roomId}`, { headers: person.session })).status).toBe(404);
});

// fails if: the candidates do not say which Collections each person lacks, or say an Owner lacks one
it("the candidates carry the Collections each person lacks", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { admin, person, roomId, collectionId } = await scenario(app, deps);

  const candidates = await expectJson(
    await app.request(`/rooms/${roomId}/candidates`, { headers: admin.session }),
    200,
    RoomCandidatesResponse,
  );

  expect(candidates.people.map((candidate) => [candidate.name, candidate.missingCollections])).toEqual([
    ["Ada", []],
    ["Cal", salesPlaybook(collectionId)],
  ]);
  expect(candidates.people[1]?.userId).toBe(person.userId);
});

// fails if: the admin's request is not a 201 with the Collections, a resend is not a 200 that emails nobody, a member
// is not refused with 403, or a person outside the Room learns it exists
it("the access request: 201 for the admin, 200 on a resend with no second email, 403 for a member, 404 outside", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, admin, person, outsider, roomId, collectionId } = await scenario(app, deps);
  const body = { eventId: nextEventId(), userId: person.userId };

  const created = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, body);
  expect(await expectJson(created, 201, AccessRequestResponse)).toEqual({ collections: salesPlaybook(collectionId) });
  const resent = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, body);
  expect(await expectJson(resent, 200, AccessRequestResponse)).toEqual({ collections: salesPlaybook(collectionId) });
  expect(deps.mailer.sent.map((email) => email.to)).toEqual(["ada@acme.test"]);

  const asOwner = await send(app, owner, "POST", `/rooms/${roomId}/access-requests`, {
    ...body,
    eventId: nextEventId(),
  });
  expect((await expectJson(asOwner, 403, Problem)).code).toBe("forbidden");
  const asOutsider = await send(app, outsider, "POST", `/rooms/${roomId}/access-requests`, {
    ...body,
    eventId: nextEventId(),
  });
  expect((await expectJson(asOutsider, 404, Problem)).code).toBe("not_found");
  const forOneWhoLacksNothing = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, {
    eventId: nextEventId(),
    userId: admin.userId,
  });
  expect((await expectJson(forOneWhoLacksNothing, 409, Problem)).code).toBe("nothing_to_request");
  expect(deps.mailer.sent).toHaveLength(1);
});

// fails if: a member of the Room who is not its admin asks for access through the API
it("a member of the Room who is not its admin gets 403 for the access request", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: owner, person, roomId } = await scenario(app, deps);
  const joined = await send(app, owner, "POST", `/rooms/${roomId}/join`, { eventId: nextEventId() });
  expect(await expectJson(joined, 201, RoomEvent)).toMatchObject({ type: "member.added" });

  const res = await send(app, owner, "POST", `/rooms/${roomId}/access-requests`, {
    eventId: nextEventId(),
    userId: person.userId,
  });

  expect((await expectJson(res, 403, Problem)).code).toBe("forbidden");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: with no email provider, as in development, a line of the request carries a message of the Room, a name or
// an address; the canary is a word only a message of the Room has
it("with the mailer that only logs, no line of the request carries the Room's messages, names or addresses", async () => {
  const testDeps = makeTestDeps();
  const app = createApp({ ...testDeps, mailer: createLogMailer(testDeps.logger) });
  const { admin, person, roomId } = await scenario(app, testDeps);
  const canary = "tangerine-7731";
  const posted = await send(app, admin.session, "POST", `/rooms/${roomId}/messages`, {
    eventId: nextEventId(),
    text: `The ${canary} deck`,
  });
  expect(posted.status).toBe(201);
  const before = testDeps.logger.lines.length;

  const res = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, {
    eventId: nextEventId(),
    userId: person.userId,
  });

  expect(res.status).toBe(201);
  const lines = JSON.stringify(testDeps.logger.lines.slice(before));
  expect(lines).toContain("access requested");
  expect(lines).toContain("email not sent: no provider configured");
  for (const leak of [canary, "Cal", "cal@acme.test", "ada@acme.test", "Sales playbook", "Launch"]) {
    expect(lines).not.toContain(leak);
  }
});

// fails if: one eventId spelled in capitals in one Room and in lowercase in another, sent at once for the same person,
// takes the lock of the request twice: both answer 201 and the Owner gets two emails, or the second ends in a 500 at
// the unique key instead of 409 event_id_conflict, whether the Rooms use the same Collection or different ones
it.each([
  ["the same Collection", false],
  ["different Collections", true],
])(
  "one eventId in capitals and in lowercase, sent at once for two Rooms with %s, is taken once",
  async (_, distinct) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const { ada: owner, admin, person, roomId, collectionId, workspaceId } = await scenario(app, deps);
    let otherCollectionId = collectionId;
    if (distinct) {
      const pricing = await expectJson(
        await send(app, owner, "POST", "/collections", { name: "Pricing", items: [] }),
        201,
        CollectionResponse,
      );
      expect((await send(app, owner, "PUT", `/collections/${pricing.id}/grants/${admin.userId}`)).status).toBe(204);
      otherCollectionId = pricing.id;
    }
    const renewals = await expectJson(
      await send(app, admin.session, "POST", "/rooms", { name: "Renewals" }),
      201,
      RoomCreatedResponse,
    );
    const linked = await send(app, admin.session, "POST", `/rooms/${renewals.id}/collections`, {
      eventId: nextEventId(),
      collectionId: otherCollectionId,
    });
    expect(linked.status).toBe(201);
    const eventId = "abcdefab-1234-4123-8123-abcdefabcdef";
    const ask = async (room: string, spelling: string) =>
      send(app, admin.session, "POST", `/rooms/${room}/access-requests`, { eventId: spelling, userId: person.userId });
    const cal = {
      workspaceId: fromPublicId("workspace", workspaceId) ?? "",
      userId: fromPublicId("user", person.userId) ?? "",
    };

    const [first, second] = await holdingPerson(cal, async () => [
      await startAndWait(1, () => ask(roomId, eventId)),
      await startAndWait(2, () => ask(renewals.id, eventId.toUpperCase())),
    ]);

    expect(await expectJson(await first.pending, 201, AccessRequestResponse)).toEqual({
      collections: salesPlaybook(collectionId),
    });
    expect((await expectJson(await second.pending, 409, Problem)).code).toBe("event_id_conflict");
    expect(deps.mailer.sent.map((email) => email.to)).toEqual(["ada@acme.test"]);
  },
);

// fails if: past 20 access requests in an hour the admin is not refused with a 429 rate_limited, its message and when
// to try again, or another refusal says when to try again (#968)
it("past 20 access requests in an hour, the admin gets 429 with retry-after", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { admin, person, roomId } = await scenario(app, deps);
  const forOneWhoLacksNothing = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, {
    eventId: nextEventId(),
    userId: admin.userId,
  });
  expect(forOneWhoLacksNothing.status).toBe(409);
  // Only the limit says when to try again.
  expect(forOneWhoLacksNothing.headers.get("retry-after")).toBeNull();
  const body = { eventId: nextEventId(), userId: person.userId };
  for (let ask = 0; ask < 19; ask += 1) {
    expect((await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, body)).status).toBeLessThan(300);
  }

  const limited = await send(app, admin.session, "POST", `/rooms/${roomId}/access-requests`, body);

  expect(await expectJson(limited, 429, Problem)).toMatchObject({
    code: "rate_limited",
    title: "Too many access requests",
    detail: "You asked for access too many times in the last hour. Wait before asking again.",
  });
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(3500);
});

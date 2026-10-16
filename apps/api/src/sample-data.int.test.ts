import { MeResponse, RoomEventsResponse, RoomListResponse, SignInPeopleResponse } from "@agora/contracts";
import { cookiesOf, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedSampleData } from "./sample-data.ts";
import { expectJson } from "./testing/expect-json.ts";

/** The API of `DEV_SIGN_IN=true` with the sample data in it. */
async function seeded() {
  const deps = makeTestDeps({}, { directSignIn: true });
  await seedSampleData(deps);
  return { deps, app: createApp(deps) };
}

/** Signs in as the person with `email` through the routes, as the sign-in page does; returns the cookie. */
async function signInAs(app: ReturnType<typeof createApp>, email: string) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  const person = people.find((candidate) => candidate.email === email);
  const response = await app.request(`/auth/sign-in-as/${person?.id}`);
  expect(response.status).toBe(302);
  return { cookie: cookiesOf(response) };
}

async function roomsOf(app: ReturnType<typeof createApp>, headers: { cookie: string }) {
  return (await expectJson(await app.request("/rooms", { headers }), 200, RoomListResponse)).rooms;
}

// fails if: the sample data lacks a second workspace, the people of each one, or the workspace of a person
it("has two workspaces with an Owner and a member each", async () => {
  const { app } = await seeded();

  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);

  expect(people.map(({ name, email, workspaceName }) => ({ name, email, workspaceName }))).toEqual([
    { name: "Ana Lima", email: "ana@acme.test", workspaceName: "Acme" },
    { name: "Bruno Costa", email: "bruno@acme.test", workspaceName: "Acme" },
    { name: "Carla Dias", email: "carla@globex.test", workspaceName: "Globex" },
    { name: "Davi Rocha", email: "davi@globex.test", workspaceName: "Globex" },
  ]);
  const ana = await expectJson(
    await app.request("/me", { headers: await signInAs(app, "ana@acme.test") }),
    200,
    MeResponse,
  );
  const davi = await expectJson(
    await app.request("/me", { headers: await signInAs(app, "davi@globex.test") }),
    200,
    MeResponse,
  );
  expect(ana.workspace).toMatchObject({ name: "Acme", role: "owner" });
  expect(davi.workspace).toMatchObject({ name: "Globex", role: "member" });
});

// fails if: a sample person signs in to an empty home, with no Room or no message to look at
it("each person has Rooms with messages", async () => {
  const { app } = await seeded();
  const ana = await signInAs(app, "ana@acme.test");

  const rooms = await roomsOf(app, ana);
  const events = await Promise.all(
    rooms.map(
      async (room) =>
        (await expectJson(await app.request(`/rooms/${room.id}/events`, { headers: ana }), 200, RoomEventsResponse))
          .events.length,
    ),
  );

  expect(rooms.map((room) => room.name).sort()).toEqual(["Launch plan", "Weekly sync"]);
  expect(events.every((count) => count >= 3)).toBe(true);
});

// fails if: a person of one sample workspace can read a Room of the other
it("a person of Acme gets 404 for a Room of Globex", async () => {
  const { app } = await seeded();
  const ana = await signInAs(app, "ana@acme.test");
  const [globexRoom] = await roomsOf(app, await signInAs(app, "carla@globex.test"));

  const room = await app.request(`/rooms/${globexRoom?.id}`, { headers: ana });
  const events = await app.request(`/rooms/${globexRoom?.id}/events`, { headers: ana });

  expect(room.status).toBe(404);
  expect(events.status).toBe(404);
  expect((await roomsOf(app, ana)).map((r) => r.id)).not.toContain(globexRoom?.id);
});

// fails if: running the seed again duplicates the people or the Rooms
it("seeding again changes nothing", async () => {
  const { deps, app } = await seeded();

  await seedSampleData(deps);

  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  expect(people).toHaveLength(4);
  expect(await roomsOf(app, await signInAs(app, "ana@acme.test"))).toHaveLength(2);
});

// fails if: the sample data can be written by the API of production
it("refuses to seed without the sign-in without a provider", async () => {
  const deps = makeTestDeps();

  await expect(seedSampleData(deps)).rejects.toThrow("DEV_SIGN_IN");
});

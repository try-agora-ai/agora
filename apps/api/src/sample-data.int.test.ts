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

/**
 * Each Room a person sees, as `[name, messages]` sorted by name. A list and not an object: two Rooms with the same
 * name stay two entries, so a seed that copies the Rooms does not pass.
 */
async function roomsWithMessages(app: ReturnType<typeof createApp>, email: string) {
  const headers = await signInAs(app, email);
  const rooms = await roomsOf(app, headers);
  const named = await Promise.all(
    rooms.map(async (room): Promise<[string, number]> => {
      const { events } = await expectJson(
        await app.request(`/rooms/${room.id}/events`, { headers }),
        200,
        RoomEventsResponse,
      );
      return [room.name, events.filter((event) => event.type === "message.posted").length];
    }),
  );
  return named.sort(([a], [b]) => a.localeCompare(b));
}

/** Every sample person with the Rooms they see and the messages in each: the whole sample data. */
const SAMPLE_ROOMS = {
  "ana@acme.test": [
    ["Launch plan", 3],
    ["Weekly sync", 3],
  ],
  "bruno@acme.test": [["Design review", 3]],
  "carla@globex.test": [["Hiring", 3]],
  "davi@globex.test": [["Onboarding", 3]],
};

async function sampleRoomsOf(app: ReturnType<typeof createApp>) {
  const found: Record<string, [string, number][]> = {};
  for (const email of Object.keys(SAMPLE_ROOMS)) found[email] = await roomsWithMessages(app, email);
  return found;
}

// fails if: a sample person signs in to an empty home, with no Room or no message to look at
it("each person has Rooms with messages", async () => {
  const { app } = await seeded();

  expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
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
  expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
});

// fails if: the sample data can be written by the API of production
it("refuses to seed without the sign-in without a provider", async () => {
  const deps = makeTestDeps();

  await expect(seedSampleData(deps)).rejects.toThrow("DEV_SIGN_IN");
});

/**
 * A clock that fails on its call number `failAt`, counting from the last `rewind`: a run stopped at that step.
 * Better Auth answers 500 for an error inside it, so `fired` tells the interruption from another failure.
 */
function interruptingClock() {
  let failAt = Number.POSITIVE_INFINITY;
  return {
    calls: 0,
    fired: false,
    now() {
      this.calls += 1;
      if (this.calls === failAt) {
        this.fired = true;
        throw new Error("interrupted");
      }
      return new Date("2026-01-01T00:00:00.000Z");
    },
    rewind(step: number) {
      failAt = step;
      this.calls = 0;
      this.fired = false;
    },
  };
}

/** Calls to the clock in a seed from an empty database: ids of people, sessions, workspaces, Rooms and messages. */
const SEED_STEPS = 34;

// fails if: the cases below stop covering every step of the seed, after it gains or loses steps
it(`a seed from an empty database takes ${SEED_STEPS} steps of the clock`, async () => {
  const clock = interruptingClock();
  const deps = makeTestDeps({ clock }, { directSignIn: true });

  clock.rewind(SEED_STEPS + 1);
  await seedSampleData(deps);
  expect(clock.calls).toBe(SEED_STEPS);
});

// fails if: a run stopped halfway leaves the sample data incomplete for good, or the next run duplicates what it had
it.each(Array.from({ length: SEED_STEPS }, (_, index) => index + 1))(
  "a run stopped at step %i is completed by the next one, without duplicates",
  async (step) => {
    const clock = interruptingClock();
    const deps = makeTestDeps({ clock }, { directSignIn: true });
    const app = createApp(deps);

    clock.rewind(step);
    await expect(seedSampleData(deps)).rejects.toThrow();
    expect(clock.fired).toBe(true);
    clock.rewind(Number.POSITIVE_INFINITY);
    await seedSampleData(deps);

    const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
    expect(people.map(({ email, workspaceName }) => ({ email, workspaceName }))).toEqual([
      { email: "ana@acme.test", workspaceName: "Acme" },
      { email: "bruno@acme.test", workspaceName: "Acme" },
      { email: "carla@globex.test", workspaceName: "Globex" },
      { email: "davi@globex.test", workspaceName: "Globex" },
    ]);
    expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
  },
);

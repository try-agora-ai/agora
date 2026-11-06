import { MeResponse, RoomCreatedResponse, RoomEventsResponse, SignInPeopleResponse } from "@agora/contracts";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedSampleData } from "./sample-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, seeded, signInAs } from "./testing/sample-data.ts";

/**
 * #335: each case below writes the whole sample data through Better Auth and the use cases, once or twice, and reads
 * it back as the four people: a seed from an empty database alone is 217 queries one after the other, and a case runs
 * from 300 to 520. Measured on 2026-10-23 on a shared machine with half of its cores busy: up to 1.5 s each; in a
 * reviewer's sandbox, past the default 5 s. Three times the default, for this file only: a case ten times slower than
 * the slowest measured still fails.
 */
const SEED_TEST_TIMEOUT_MS = 15_000;

// fails if: the sample data lacks a second workspace, the people of each one, or the workspace of a person
it(
  "has two workspaces with an Owner and a member each",
  async () => {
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
  },
  SEED_TEST_TIMEOUT_MS,
);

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

/**
 * Every sample person with the Rooms they see and the messages in each: the whole sample data. The Owners also see
 * the default Room of their workspace (#115); the members join the workspace through the direct sign-in, not an
 * invite, so they are not in it.
 */
const SAMPLE_ROOMS = {
  "ana@acme.test": [
    ["General", 0],
    ["Launch plan", 3],
    ["Weekly sync", 3],
  ],
  "bruno@acme.test": [["Design review", 3]],
  "carla@globex.test": [
    ["General", 0],
    ["Hiring", 3],
  ],
  "davi@globex.test": [["Onboarding", 3]],
};

async function sampleRoomsOf(app: ReturnType<typeof createApp>) {
  const found: Record<string, [string, number][]> = {};
  for (const email of Object.keys(SAMPLE_ROOMS)) found[email] = await roomsWithMessages(app, email);
  return found;
}

// fails if: a sample person signs in to an empty home, with no Room or no message to look at
it(
  "each person has Rooms with messages",
  async () => {
    const { app } = await seeded();

    expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
  },
  SEED_TEST_TIMEOUT_MS,
);

// fails if: a person of one sample workspace can read a Room of the other
it(
  "a person of Acme gets 404 for a Room of Globex",
  async () => {
    const { app } = await seeded();
    const ana = await signInAs(app, "ana@acme.test");
    const [globexRoom] = await roomsOf(app, await signInAs(app, "carla@globex.test"));

    const room = await app.request(`/rooms/${globexRoom?.id}`, { headers: ana });
    const events = await app.request(`/rooms/${globexRoom?.id}/events`, { headers: ana });

    expect(room.status).toBe(404);
    expect(events.status).toBe(404);
    expect((await roomsOf(app, ana)).map((r) => r.id)).not.toContain(globexRoom?.id);
  },
  SEED_TEST_TIMEOUT_MS,
);

// fails if: running the seed again duplicates the people or the Rooms
it(
  "seeding again changes nothing",
  async () => {
    const { deps, app } = await seeded();

    await seedSampleData(deps);

    const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
    expect(people).toHaveLength(4);
    expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
  },
  SEED_TEST_TIMEOUT_MS,
);

/** The id of the sample person with `email`, as the sign-in page lists it. */
async function idOf(app: ReturnType<typeof createApp>, email: string) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  return people.find((person) => person.email === email)?.id;
}

/** `by` sends `method` to `path` from Members, as the web does. */
async function asPerson(app: ReturnType<typeof createApp>, by: string, method: string, path: string, body?: unknown) {
  const session = await signInAs(app, by);
  return app.request(path, {
    method,
    headers: { ...session, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function peopleIn(app: ReturnType<typeof createApp>) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  return people.map(({ email, workspaceName }) => ({ email, workspaceName }));
}

// fails if: the sign-in page still shows a person removed from the workspace in it (ADR-0024)
it(
  "a person removed from their workspace is listed without one",
  async () => {
    const { app } = await seeded();

    const removed = await asPerson(app, "ana@acme.test", "DELETE", `/members/${await idOf(app, "bruno@acme.test")}`);

    expect(removed.status).toBe(204);
    expect(await peopleIn(app)).toEqual([
      { email: "ana@acme.test", workspaceName: "Acme" },
      { email: "carla@globex.test", workspaceName: "Globex" },
      { email: "davi@globex.test", workspaceName: "Globex" },
      { email: "bruno@acme.test", workspaceName: null },
    ]);
  },
  SEED_TEST_TIMEOUT_MS,
);

// fails if: removing a sample member from Members breaks the next `bun run dev`, or leaves them out for good
it(
  "seeding again puts a removed member back in the sample workspace with their Rooms",
  async () => {
    const { deps, app } = await seeded();
    await asPerson(app, "ana@acme.test", "DELETE", `/members/${await idOf(app, "bruno@acme.test")}`);

    await seedSampleData(deps);

    expect(await peopleIn(app)).toEqual([
      { email: "ana@acme.test", workspaceName: "Acme" },
      { email: "bruno@acme.test", workspaceName: "Acme" },
      { email: "carla@globex.test", workspaceName: "Globex" },
      { email: "davi@globex.test", workspaceName: "Globex" },
    ]);
    const bruno = await expectJson(
      await app.request("/me", { headers: await signInAs(app, "bruno@acme.test") }),
      200,
      MeResponse,
    );
    expect(bruno.workspace).toMatchObject({ name: "Acme", role: "member" });
    expect(await roomsWithMessages(app, "bruno@acme.test")).toEqual([["Design review", 3]]);
  },
  SEED_TEST_TIMEOUT_MS,
);

// fails if: removing the sample Owner, after promoting the member, makes the next seed create a second Acme
it(
  "seeding again puts a removed Owner back in the sample workspace as its Owner",
  async () => {
    const { deps, app } = await seeded();
    const bruno = await idOf(app, "bruno@acme.test");
    const promoted = await asPerson(app, "ana@acme.test", "PUT", `/members/${bruno}/role`, { role: "owner" });
    expect(promoted.status).toBe(200);
    const removed = await asPerson(app, "bruno@acme.test", "DELETE", `/members/${await idOf(app, "ana@acme.test")}`);
    expect(removed.status).toBe(204);

    await seedSampleData(deps);

    const ana = await expectJson(
      await app.request("/me", { headers: await signInAs(app, "ana@acme.test") }),
      200,
      MeResponse,
    );
    const brunoMe = await expectJson(
      await app.request("/me", { headers: await signInAs(app, "bruno@acme.test") }),
      200,
      MeResponse,
    );
    expect(ana.workspace).toMatchObject({ name: "Acme", role: "owner" });
    expect(ana.workspace?.id).toBe(brunoMe.workspace?.id);
    expect(await roomsWithMessages(app, "ana@acme.test")).toEqual([
      ["Launch plan", 3],
      ["Weekly sync", 3],
    ]);
  },
  SEED_TEST_TIMEOUT_MS,
);

// fails if: the seed skips a message of the sample person because someone else sent one with its id and text (#215)
it(
  "seeding again refuses a Room where another person sent a sample message with its id",
  async () => {
    const { deps, app } = await seeded();
    const [oldPlan] = (await roomsOf(app, await signInAs(app, "ana@acme.test"))).filter(
      (room) => room.name === "Launch plan",
    );
    const renamed = await asPerson(app, "ana@acme.test", "PATCH", `/rooms/${oldPlan?.id}`, {
      eventId: "0199f000-0000-7000-8000-000000000001",
      name: "Old launch plan",
    });
    expect(renamed.status).toBe(201);
    const created = await asPerson(app, "ana@acme.test", "POST", "/rooms", { name: "Launch plan" });
    const launchPlan = await expectJson(created, 201, RoomCreatedResponse);
    const added = await asPerson(app, "ana@acme.test", "POST", `/rooms/${launchPlan.id}/members`, {
      eventId: "0199f000-0000-7000-8000-000000000002",
      userId: await idOf(app, "bruno@acme.test"),
    });
    expect(added.status).toBe(201);
    const posted = await asPerson(app, "bruno@acme.test", "POST", `/rooms/${launchPlan.id}/messages`, {
      eventId: "03b985df-3cc4-533b-9e37-04c75dd4ca36",
      text: "Kicking off the launch plan for the new onboarding.",
    });
    expect(posted.status).toBe(201);

    await expect(seedSampleData(deps)).rejects.toThrow("The sample message was refused: event_id_conflict");
  },
  SEED_TEST_TIMEOUT_MS,
);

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

/** Calls to the clock in a seed from an empty database: ids of people, sessions, workspaces, Company Collections, Rooms and messages. */
const SEED_STEPS = 36;

// fails if: the cases below stop covering every step of the seed, after it gains or loses steps
it(
  `a seed from an empty database takes ${SEED_STEPS} steps of the clock`,
  async () => {
    const clock = interruptingClock();
    const deps = makeTestDeps({ clock }, { directSignIn: true });

    clock.rewind(SEED_STEPS + 1);
    await seedSampleData(deps);
    expect(clock.calls).toBe(SEED_STEPS);
  },
  SEED_TEST_TIMEOUT_MS,
);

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
  SEED_TEST_TIMEOUT_MS,
);

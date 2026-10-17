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

/**
 * The whole log of every sample Room, as each person reads it, the Rooms sorted by name: a message of the person
 * reading as `[seq, eventId, text]`, any other event as `[seq, type, author]`.
 */
async function sampleLogOf(app: ReturnType<typeof createApp>) {
  const found: Record<string, Array<[string, unknown[][]]>> = {};
  for (const email of Object.keys(SAMPLE_ROOMS)) {
    const headers = await signInAs(app, email);
    const me = await expectJson(await app.request("/me", { headers }), 200, MeResponse);
    const rooms = await roomsOf(app, headers);
    const logs = await Promise.all(
      rooms.map(async (room): Promise<[string, unknown[][]]> => {
        const { events } = await expectJson(
          await app.request(`/rooms/${room.id}/events`, { headers }),
          200,
          RoomEventsResponse,
        );
        return [
          room.name,
          events.map((event) =>
            event.type === "message.posted" && event.author.id === me.user.id
              ? [event.seq, event.eventId, event.payload.text]
              : [event.seq, event.type, "author" in event ? event.author : null],
          ),
        ];
      }),
    );
    found[email] = logs.sort(([a], [b]) => a.localeCompare(b));
  }
  return found;
}

/** What the seed wrote before #215, read with `sampleLogOf`. */
const SAMPLE_LOG = {
  "ana@acme.test": [
    ["General", []],
    [
      "Launch plan",
      [
        [1, "31c74d6b-ddc9-8170-b4d1-b624cbbfa5d3", "Kicking off the launch plan for the new onboarding."],
        [2, "a20dcd8e-48f3-8043-b4d9-86c49fec9193", "First draft of the timeline is in the doc, comments welcome."],
        [3, "af1c3cb4-65ae-82af-a63c-1e338b76e476", "Let's freeze the scope by Friday."],
      ],
    ],
    [
      "Weekly sync",
      [
        [1, "934fbd43-696e-8eb0-94a0-6cccc1368506", "Agenda for Monday: hiring, launch, support backlog."],
        [2, "9efa2a50-0edd-8660-9d7e-35fdb9e93ca3", "Support backlog is down to 12."],
        [3, "ec96d17b-fbf5-803b-97e0-18b843e3b23b", "Thanks!"],
      ],
    ],
  ],
  "bruno@acme.test": [
    [
      "Design review",
      [
        [1, "e46c69f5-38a5-8132-8f93-45dca47fbebe", "New sign-in screens are ready for review."],
        [2, "68e2c18b-750d-8af7-9f2d-919193e6fe44", "Two variants of the empty state."],
        [3, "109c1981-0744-88ab-a9dc-115e07f6675a", "Ping me here."],
      ],
    ],
  ],
  "carla@globex.test": [
    ["General", []],
    [
      "Hiring",
      [
        [1, "3f975600-e6c2-831e-8f52-88a5eb1e0dbd", "Three candidates for the backend role."],
        [2, "7661fd72-fe4b-8a38-b75f-7c37e69aaf1e", "Interviews next Tuesday."],
        [3, "228dd6c6-d4ab-8be8-b641-ffa7fe38f790", "Scorecards due Wednesday."],
      ],
    ],
  ],
  "davi@globex.test": [
    [
      "Onboarding",
      [
        [1, "9a02ceee-2611-8553-8274-e7535c2ff1a6", "Welcome aboard!"],
        [2, "0f66007f-2f66-80f7-aa6a-614a0a2e369e", "Your laptop arrives on Monday."],
        [3, "0881a709-be92-8d50-8f19-1ebb918228cf", "Ask anything here."],
      ],
    ],
  ],
};

// fails if: a cheaper seed writes another log than the one it wrote before #215 (another text, id, order or author)
it("seeding once or twice writes the same log in every sample Room", async () => {
  const { deps, app } = await seeded();
  const once = await sampleLogOf(app);

  await seedSampleData(deps);

  expect(once).toEqual(SAMPLE_LOG);
  expect(await sampleLogOf(app)).toEqual(SAMPLE_LOG);
});

// fails if: seeding again sends the Rooms every message they already have, the cost of each run of `bun run dev` (#215)
it("seeding again sends no message the Rooms already have", async () => {
  const { deps } = await seeded();
  const before = deps.logger.lines.length;

  await seedSampleData(deps);

  const writes = deps.logger.lines
    .slice(before)
    .filter((line) => line.msg === "room event appended" || line.msg === "room event resend absorbed");
  expect(writes).toEqual([]);
});

// fails if: running the seed again duplicates the people or the Rooms
it("seeding again changes nothing", async () => {
  const { deps, app } = await seeded();

  await seedSampleData(deps);

  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  expect(people).toHaveLength(4);
  expect(await sampleRoomsOf(app)).toEqual(SAMPLE_ROOMS);
});

/** The id of the sample person with `email`, as the sign-in page lists it. */
async function idOf(app: ReturnType<typeof createApp>, email: string) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  return people.find((person) => person.email === email)?.id;
}

/** `by` sends `method` to `path` from Members, as the web does. */
async function asPerson(app: ReturnType<typeof createApp>, by: string, method: string, path: string, body?: unknown) {
  const { cookie } = await signInAs(app, by);
  return app.request(path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function peopleIn(app: ReturnType<typeof createApp>) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  return people.map(({ email, workspaceName }) => ({ email, workspaceName }));
}

// fails if: the sign-in page still shows a person removed from the workspace in it (ADR-0024)
it("a person removed from their workspace is listed without one", async () => {
  const { app } = await seeded();

  const removed = await asPerson(app, "ana@acme.test", "DELETE", `/members/${await idOf(app, "bruno@acme.test")}`);

  expect(removed.status).toBe(204);
  expect(await peopleIn(app)).toEqual([
    { email: "ana@acme.test", workspaceName: "Acme" },
    { email: "carla@globex.test", workspaceName: "Globex" },
    { email: "davi@globex.test", workspaceName: "Globex" },
    { email: "bruno@acme.test", workspaceName: null },
  ]);
});

// fails if: removing a sample member from Members breaks the next `bun run dev`, or leaves them out for good
it("seeding again puts a removed member back in the sample workspace with their Rooms", async () => {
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
});

// fails if: removing the sample Owner, after promoting the member, makes the next seed create a second Acme
it("seeding again puts a removed Owner back in the sample workspace as its Owner", async () => {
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

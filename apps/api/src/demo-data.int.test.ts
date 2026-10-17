import {
  AgentListResponse,
  MeResponse,
  RoomEventsResponse,
  RoomResponse,
  SignInPeopleResponse,
} from "@agora/contracts";
import { createOpenAiModels } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedDemoData } from "./demo-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, signInAs } from "./testing/sample-data.ts";

type App = ReturnType<typeof createApp>;

/** The API of `DEV_SIGN_IN=true` with the demo data in it, offering the models production offers. */
async function demo() {
  const deps = makeTestDeps({ modelProviders: [createOpenAiModels()] }, { directSignIn: true });
  await seedDemoData(deps);
  return { deps, app: createApp(deps) };
}

async function peopleOf(app: App) {
  const { people } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  return people;
}

/** Everything the demo shows, read through the API as the web reads it. */
async function demoAsSeen(app: App) {
  const people = await peopleOf(app);
  const roles: Record<string, string | undefined> = {};
  for (const person of people) {
    const me = await expectJson(
      await app.request("/me", { headers: await signInAs(app, person.email) }),
      200,
      MeResponse,
    );
    roles[person.email] = me.workspace?.role;
  }
  const igor = await signInAs(app, "igor@northwind.test");
  const { agents } = await expectJson(await app.request("/agents", { headers: igor }), 200, AgentListResponse);
  const rooms = await roomsOf(app, igor);
  const planning = rooms.filter((room) => room.name === "Launch planning");
  const detail = await expectJson(await app.request(`/rooms/${planning[0]?.id}`, { headers: igor }), 200, RoomResponse);
  const { events } = await expectJson(
    await app.request(`/rooms/${planning[0]?.id}/events`, { headers: igor }),
    200,
    RoomEventsResponse,
  );
  // The log names an author by id; the Room's members name them.
  const nameOf = new Map(detail.members.map((member) => [member.userId, member.name]));
  return {
    people: people.map(({ name, email, workspaceName }) => ({ name, email, workspaceName })),
    roles,
    agents: agents.map(({ name, instructions, model }) => ({ name, instructions, model: model.id })),
    planningRooms: planning.length,
    // Sorted: two members who joined at the same instant (the test's clock is fixed) come in no set order.
    members: detail.members.map(({ name, role }) => ({ name, role })).sort((a, b) => a.name.localeCompare(b.name)),
    roomAgents: detail.agents.map(({ name }) => name),
    messages: events.flatMap((event) =>
      event.type === "message.posted" ? [`${nameOf.get(event.author.id)}: ${event.payload.text}`] : [],
    ),
  };
}

const DEMO = {
  people: [
    { name: "Helena Prado", email: "helena@northwind.test", workspaceName: "Northwind" },
    { name: "Igor Santos", email: "igor@northwind.test", workspaceName: "Northwind" },
    { name: "Julia Reis", email: "julia@northwind.test", workspaceName: "Northwind" },
  ],
  roles: { "helena@northwind.test": "owner", "igor@northwind.test": "member", "julia@northwind.test": "member" },
  agents: [
    {
      name: "Atlas",
      instructions:
        "You are Atlas, the team's assistant. Answer in a few short sentences. When asked for a summary, list what " +
        "the people in the Room agreed on.",
      model: "gpt-5-mini",
    },
  ],
  planningRooms: 1,
  members: [
    { name: "Igor Santos", role: "admin" },
    { name: "Julia Reis", role: "member" },
  ],
  roomAgents: ["Atlas"],
  messages: [
    "Igor Santos: Let's plan the launch of the new onboarding here.",
    "Julia Reis: I can have the release notes ready by Thursday.",
    "Igor Santos: Great. Then we ship on Friday morning.",
    "Julia Reis: Agreed, and I'll warn support on Thursday afternoon.",
  ],
};

// fails if: the demo lacks the workspace, one of its three people, the Owner, Atlas, or the Room with its messages
it("builds one workspace with an Owner, two members, Atlas and a Room with messages", async () => {
  const { app } = await demo();

  expect((await peopleOf(app)).map(({ email }) => email)).toEqual(DEMO.people.map(({ email }) => email));
  expect(await demoAsSeen(app)).toEqual(DEMO);
});

// fails if: running the demo command again fails, or duplicates a person, the agent, the Room or a message
it("seeding the demo again changes nothing", async () => {
  const { deps, app } = await demo();

  await seedDemoData(deps);

  expect((await peopleOf(app)).map(({ email }) => email)).toEqual(DEMO.people.map(({ email }) => email));
  expect(await demoAsSeen(app)).toEqual(DEMO);
});

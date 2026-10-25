import { RoomResponse, SignInPeopleResponse } from "@agora/contracts";
import { createOpenAiModels } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedPermissionsDemoData } from "./permissions-demo-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, signInAs } from "./testing/sample-data.ts";

type App = ReturnType<typeof createApp>;

async function demo() {
  const deps = makeTestDeps({ modelProviders: [createOpenAiModels()] }, { directSignIn: true });
  await seedPermissionsDemoData(deps);
  return { deps, app: createApp(deps) };
}

/** What the permissions demo starts from, read through the API as the web reads it. */
async function permissionsDemoAsSeen(app: App) {
  const { people: listed } = await expectJson(await app.request("/auth/people"), 200, SignInPeopleResponse);
  const bruno = listed.find((person) => person.email === "bruno@northwind.test");
  if (!bruno) return { bruno: "missing" };
  const people = {
    helena: await signInAs(app, "helena@northwind.test"),
    igor: await signInAs(app, "igor@northwind.test"),
    julia: await signInAs(app, "julia@northwind.test"),
    bruno: await signInAs(app, "bruno@northwind.test"),
  };
  const roomsNamed = async (headers: { cookie: string }, name: string) =>
    (await roomsOf(app, headers)).filter((room) => room.name === name);
  const desks = await roomsNamed(people.julia, "Sales desk");
  const detail = desks[0]
    ? await expectJson(await app.request(`/rooms/${desks[0].id}`, { headers: people.julia }), 200, RoomResponse)
    : { members: [], agents: [] };
  const member = async (headers: { cookie: string }) =>
    (await roomsNamed(headers, "Sales desk")).some((room) => room.access === "member");
  return {
    bruno: { name: bruno.name, workspaceName: bruno.workspaceName },
    memberOfTheDesk: {
      helena: await member(people.helena),
      igor: await member(people.igor),
      julia: await member(people.julia),
      bruno: await member(people.bruno),
    },
    deskRooms: desks.length,
    members: detail.members.map(({ name, role }) => ({ name, role })).sort((a, b) => a.name.localeCompare(b.name)),
    agents: detail.agents.map(({ name }) => name),
    juliaRunsTheLibraryRoom: (await roomsNamed(people.julia, "Handbook questions")).length === 1,
  };
}

const PERMISSIONS_DEMO = {
  bruno: { name: "Bruno Martins", workspaceName: "Northwind" },
  memberOfTheDesk: { helena: true, igor: false, julia: true, bruno: true },
  deskRooms: 1,
  members: [
    { name: "Bruno Martins", role: "member" },
    { name: "Helena Prado", role: "member" },
    { name: "Julia Reis", role: "admin" },
  ],
  agents: ["Atlas"],
  juliaRunsTheLibraryRoom: true,
};

// fails if: the permissions demo lacks Bruno, or the Room Julia runs with Bruno, the Owner and Atlas in it, or drops
// the Library's demo it builds on
it("adds to the Library demo Bruno and a Room that Julia runs with him, the Owner and Atlas", async () => {
  const { app } = await demo();

  expect(await permissionsDemoAsSeen(app)).toEqual(PERMISSIONS_DEMO);
});

// fails if: running the permissions demo command again fails, or duplicates Bruno, the Room, a member or the agent
it("seeding the permissions demo again changes nothing", async () => {
  const { deps, app } = await demo();

  await seedPermissionsDemoData(deps);

  expect(await permissionsDemoAsSeen(app)).toEqual(PERMISSIONS_DEMO);
});

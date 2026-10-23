import { RoomResponse } from "@agora/contracts";
import { createOpenAiModels } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { seedLibraryDemoData } from "./library-demo-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, signInAs } from "./testing/sample-data.ts";

type App = ReturnType<typeof createApp>;

async function demo() {
  const deps = makeTestDeps({ modelProviders: [createOpenAiModels()] }, { directSignIn: true });
  await seedLibraryDemoData(deps);
  return { deps, app: createApp(deps) };
}

/** What the Library demo starts from, read through the API as the web reads it: each person's Rooms and the new one. */
async function libraryDemoAsSeen(app: App) {
  const helena = await signInAs(app, "helena@northwind.test");
  const igor = await signInAs(app, "igor@northwind.test");
  const julia = await signInAs(app, "julia@northwind.test");
  const sees = async (headers: { cookie: string }) =>
    (await roomsOf(app, headers)).some((room) => room.name === "Handbook questions");
  const questions = (await roomsOf(app, julia)).filter((room) => room.name === "Handbook questions");
  const detail = questions[0]
    ? await expectJson(await app.request(`/rooms/${questions[0].id}`, { headers: julia }), 200, RoomResponse)
    : { members: [], agents: [] };
  return {
    seesTheRoom: { helena: await sees(helena), igor: await sees(igor), julia: await sees(julia) },
    seesTheEpic1Room: (await roomsOf(app, igor)).some((room) => room.name === "Launch planning"),
    questionsRooms: questions.length,
    members: detail.members.map(({ name, role }) => ({ name, role })).sort((a, b) => a.name.localeCompare(b.name)),
    agents: detail.agents.map(({ name }) => name),
  };
}

const LIBRARY_DEMO = {
  seesTheRoom: { helena: false, igor: true, julia: true },
  seesTheEpic1Room: true,
  questionsRooms: 1,
  members: [
    { name: "Igor Santos", role: "member" },
    { name: "Julia Reis", role: "admin" },
  ],
  agents: ["Atlas"],
};

// fails if: the Library demo lacks the Room Julia runs, with Igor and Atlas in it, or drops the demo of the epic 1
it("adds to the demo a Room that Julia runs, with Igor and Atlas, for the Library walkthrough", async () => {
  const { app } = await demo();

  expect(await libraryDemoAsSeen(app)).toEqual(LIBRARY_DEMO);
});

// fails if: running the Library demo command again fails, or duplicates the Room, a member or the agent
it("seeding the Library demo again changes nothing", async () => {
  const { deps, app } = await demo();

  await seedLibraryDemoData(deps);

  expect(await libraryDemoAsSeen(app)).toEqual(LIBRARY_DEMO);
});

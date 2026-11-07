import { AgentListResponse, AllRoomsResponse, CollectionListResponse, RoomResponse } from "@agora/contracts";
import { createOpenAiModels } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { seedActionsDemoData } from "./actions-demo-data.ts";
import { createApp } from "./app.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, signInAs } from "./testing/sample-data.ts";

// fails if: the actions walkthrough lacks Ana, Bruno, their Room, its Collection or either collaborating agent,
// or seeding it again duplicates a Room, member, Collection or agent.
it.each([1, 2])(
  "prepares the actions walkthrough through the web's use cases after %i seed invocations",
  async (count) => {
    const deps = makeTestDeps({ modelProviders: [createOpenAiModels()] }, { directSignIn: true });
    for (let invocation = 0; invocation < count; invocation++) await seedActionsDemoData(deps);
    const app = createApp(deps);
    const owner = await signInAs(app, "helena@northwind.test");
    const { rooms } = await expectJson(await app.request("/rooms/all", { headers: owner }), 200, AllRoomsResponse);
    expect(rooms.filter((room) => room.name === "Action desk")).toHaveLength(1);
    const room = rooms.find((room) => room.name === "Action desk");
    const detail = await expectJson(await app.request(`/rooms/${room?.id}`, { headers: owner }), 200, RoomResponse);
    expect(
      detail.members.map(({ name, role }) => ({ name, role })).sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual([
      { name: "Ana Souza", role: "admin" },
      { name: "Bruno Martins", role: "member" },
    ]);
    expect(detail.agents.map(({ name }) => name).sort()).toEqual(["Analista", "Atlas", "Redator"]);
    const { collections } = await expectJson(
      await app.request("/collections", { headers: owner }),
      200,
      CollectionListResponse,
    );
    expect(collections.map(({ name }) => name)).toEqual(["Company", "Delivery"]);
    for (const email of ["ana@northwind.test", "bruno@northwind.test"]) {
      const headers = await signInAs(app, email);
      expect((await roomsOf(app, headers)).find((candidate) => candidate.id === room?.id)?.access).toBe("member");
      const readable = await expectJson(await app.request("/collections", { headers }), 200, CollectionListResponse);
      expect(readable.collections.map(({ name }) => name)).toEqual(["Company", "Delivery"]);
    }
    const { agents } = await expectJson(await app.request("/agents", { headers: owner }), 200, AgentListResponse);
    expect(agents.map(({ name }) => name).sort()).toEqual(["Analista", "Atlas", "Redator"]);
  },
);

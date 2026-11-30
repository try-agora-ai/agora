import { Problem, RoomToolListResponse, toPublicId } from "@agora/contracts";
import {
  type FakeLinearMcpServer,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  roomWithAgent,
  signIn,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #422: the Tools of the Room's agents for Room settings, read only, through the route the web reads.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

// fails if: the route leaves out a Tool of the Room's agents, answers outside the contract, or lets another workspace
// read it
it("answers the Room's Tools to its Owner and 404 to someone of another workspace", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN, read: ["list_issues"] });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const path = `/rooms/${toPublicId("room", roomId)}/tools`;

  const read = await expectJson(
    await app.request(path, { headers: await signIn(deps, "google", ada) }),
    200,
    RoomToolListResponse,
  );
  const outsider = await signIn(deps, "google", zed);
  await app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(outsider), "content-type": "application/json" },
    body: JSON.stringify({ name: "Globex" }),
  });
  const refused = await expectJson(await app.request(path, { headers: outsider }), 404, Problem);

  expect(read).toEqual({
    canManageTools: true,
    tools: [
      {
        id: toPublicId("tool", toolId),
        name: "Linear",
        agents: [{ id: toPublicId("agent", agentId), name: "Atlas" }],
        read: 2,
        needsApproval: 1,
        filtered: null,
      },
    ],
  });
  expect(refused.code).toBe("not_found");
});

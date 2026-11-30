import { AgentToolAccessResponse, Problem, toPublicId, UnapprovedWritesResponse } from "@agora/contracts";
import {
  type FakeLinearMcpServer,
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

// ADR-0168: an agent's access level on each Tool, through the routes the Tool's page and the agent's editor read.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

// fails if: the routes answer outside the contract, a Tool connected after the agent is not its at "Read and write",
// the Owner cannot narrow it, or someone of another workspace reads or changes the levels
it("the Owner reads and narrows an agent's level on a Tool; another workspace gets 404", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  const tool = toPublicId("tool", toolId);
  const agent = toPublicId("agent", agentId);
  const headers = await signIn(deps, "google", ada);

  const before = await expectJson(
    await app.request(`/library/tools/${tool}/access`, { headers }),
    200,
    AgentToolAccessResponse,
  );
  const narrowed = await app.request(`/library/tools/${tool}/access/${agent}`, {
    method: "PUT",
    headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
    body: JSON.stringify({ level: "read_only" }),
  });
  const after = await expectJson(
    await app.request(`/library/tools/access?agentId=${agent}`, { headers }),
    200,
    AgentToolAccessResponse,
  );
  const writes = await expectJson(
    await app.request(`/library/tools/${tool}/unapproved-writes`, { headers }),
    200,
    UnapprovedWritesResponse,
  );

  expect(before.items).toEqual([
    { agent: { id: agent, name: "Atlas" }, tool: { id: tool, name: "Linear" }, level: "read_write" },
  ]);
  expect(narrowed.status).toBe(204);
  expect(after.items.map((each) => each.level)).toEqual(["read_only"]);
  expect(writes.items).toEqual([]);

  const outsider = await signIn(deps, "google", zed);
  await app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(outsider), "content-type": "application/json" },
    body: JSON.stringify({ name: "Globex" }),
  });
  for (const [path, method] of [
    [`/library/tools/${tool}/access`, "GET"],
    [`/library/tools/access?agentId=${agent}`, "GET"],
    [`/library/tools/${tool}/unapproved-writes`, "GET"],
    [`/library/tools/${tool}/access/${agent}`, "PUT"],
  ] as const) {
    const refused = await app.request(path, {
      method,
      headers: { ...Object.fromEntries(outsider), "content-type": "application/json" },
      ...(method === "PUT" ? { body: JSON.stringify({ level: "read_write" }) } : {}),
    });
    expect((await expectJson(refused, 404, Problem)).code).toBe("not_found");
  }
  const unchanged = await expectJson(
    await app.request(`/library/tools/${tool}/access`, { headers }),
    200,
    AgentToolAccessResponse,
  );
  expect(unchanged.items.map((each) => each.level)).toEqual(["read_only"]);
});

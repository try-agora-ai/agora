import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { agentKnows } from "../../testing/library.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, refuseToolToken, toolServerFor } from "../../testing/tools.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { addRoomAgent } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { listRoomSettingsTools } from "./room-settings-tools.ts";

// #422: the Tools of the Room's agents, as Room settings shows them to whoever reads the Room, each filtered by the
// rule the run uses (ADR-0064).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear) }), linear };
}

/** A Collection of `owner`'s workspace, of a data source of the faked Core, linked to no Room. */
async function collectionOf(deps: TestDeps, owner: AuthContext, name: string): Promise<string> {
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: `${name} wiki`, kind: "notion" });
  const created = await createCollection(deps, owner, { name, items: [{ dataSourceId }] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

const summary = (tools: Awaited<ReturnType<typeof listRoomSettingsTools>>) =>
  tools.ok
    ? tools.value.tools.map(({ name, agents, read, needsApproval, refusal }) => ({
        name,
        agents: agents.map((agent) => agent.name),
        read,
        needsApproval,
        refusal,
      }))
    : tools.error.code;

// fails if: Room settings lists a Tool no agent of the Room has, miscounts its operations, or shows a usable Tool as
// filtered
it("lists the Tools the Room's agents have, with their agents and how many operations read or need approval", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const given = await linearTool(deps, owner, linear, { token: TOKEN, read: ["list_issues", "get_issue"] });
  await linearTool(deps, owner, linear, { token: TOKEN, name: "Unused" });
  await giveAtlasTools(deps, owner, agentId, [given]);

  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: null },
  ]);
});

// fails if: a Tool of a Collection the agent does not bring to the Room shows as usable, or the agent learning the
// Collection does not change it (the reason comes from the run's rule, not a copy)
it("shows a Tool of a Collection the Room does not use as filtered, until its agent knows the Collection", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const sales = await collectionOf(deps, owner, "Sales playbook");
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN, audienceCollectionId: sales });
  await giveAtlasTools(deps, owner, agentId, [toolId]);

  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: "audience_not_in_room" },
  ]);
  await agentKnows(deps, owner, agentId, [sales]);
  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: null },
  ]);
});

// fails if: a Tool whose account needs reconnecting shows as usable
it("shows a Tool whose account needs reconnecting as filtered", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  await refuseToolToken(deps, owner, toolId);

  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: "needs_reconnecting" },
  ]);
});

// fails if: a member is offered Manage in Library → Tools, or the Owner is not
it("only the workspace Owner may manage the Tools from Room settings", async () => {
  const { deps } = await withLinear();
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, bea);

  const asOwner = await listRoomSettingsTools(deps, owner, roomId);
  const asMember = await listRoomSettingsTools(deps, member, roomId);

  expect([asOwner.ok && asOwner.value.canManageTools, asMember.ok && asMember.value.canManageTools]).toEqual([
    true,
    false,
  ]);
});

// fails if: someone outside the Room, or another workspace, reads its Tools
it("whoever does not read the Room, in the workspace or another one, gets room_not_found", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  await giveAtlasTools(deps, owner, agentId, [await linearTool(deps, owner, linear, { token: TOKEN })]);
  const outsider = await personIn(deps, owner.workspaceId, cid, "member");
  const other = await roomWithAgent(deps, bob);

  expect(summary(await listRoomSettingsTools(deps, outsider.auth, roomId))).toBe("room_not_found");
  expect(summary(await listRoomSettingsTools(deps, other.owner, roomId))).toBe("room_not_found");
  expect(summary(await listRoomSettingsTools(deps, other.owner, other.roomId))).toEqual([]);
});

// fails if: a Tool for a Collection shows as usable for an agent that does not know it because another agent of the
// Room brought it, or as filtered when one of its agents knows it (#755, ADR-0082)
it("a Tool for a Collection applies in the Room only for an agent of it that knows the Collection", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const sales = await collectionOf(deps, owner, "Sales playbook");
  // ADR-0168: the Tool, connected before Scout exists, is Atlas's only.
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN, audienceCollectionId: sales });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [sales] });
  if (!scout.ok) throw new Error(scout.error.code);
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: scout.value.id });
  expect(added.ok).toBe(true);

  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: "audience_not_in_room" },
  ]);
  await giveAtlasTools(deps, owner, scout.value.id, [toolId]);
  // The agents in no particular order: by name here.
  const both = summary(await listRoomSettingsTools(deps, owner, roomId));
  expect(typeof both === "string" ? both : both.map((tool) => ({ ...tool, agents: tool.agents.sort() }))).toEqual([
    { name: "Linear", agents: ["Atlas", "Scout"], read: 2, needsApproval: 1, refusal: null },
  ]);
});

// fails if: a Tool of an agent suspended in the Room still shows in Room settings (#757, ADR-0082)
it("a Tool of an agent suspended in the Room leaves Room settings until the agent is back", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const pricing = await collectionOf(deps, owner, "Pricing");
  const knowing = (collectionIds: string[]) =>
    editAgent(deps, owner, agentId, { ...ATLAS, toolIds: [toolId], collectionIds });

  // Bea does not read Pricing: Atlas is suspended in the Room.
  expect((await knowing([pricing])).ok).toBe(true);
  const suspended = summary(await listRoomSettingsTools(deps, owner, roomId));
  expect((await knowing([])).ok).toBe(true);

  expect(suspended).toEqual([]);
  expect(summary(await listRoomSettingsTools(deps, owner, roomId))).toEqual([
    { name: "Linear", agents: ["Atlas"], read: 2, needsApproval: 1, refusal: null },
  ]);
  expect(member.userId).not.toBe(owner.userId);
});

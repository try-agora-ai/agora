import { AgentKnowledgeImpactResponse, Problem, RoomAgentKnowledgeResponse, toPublicId } from "@agora/contracts";
import { archiveAgent, createCollection, editAgent, getAgent, grantAccess, listRoomEvents } from "@agora/domain";
import { joinWorkspace, makeTestDeps, memberOfRoom, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bruno = { subject: "google-bruno", email: "bruno@acme.test", name: "Bruno" };
const atlas = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "test-small" };

async function scenario() {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, bruno);
  const sales = await createCollection(deps, owner, { name: "Sales playbook", items: [] });
  const pricing = await createCollection(deps, owner, { name: "Pricing", items: [] });
  if (!sales.ok || !pricing.ok) throw new Error("The Collections were not created");
  const headers = await signIn(deps, "google", ada);
  const path = `/rooms/${toPublicId("room", roomId)}/agent-knowledge`;
  return { deps, app, owner, roomId, agentId, member, sales: sales.value.id, pricing: pricing.value.id, headers, path };
}

// fails if: the panel loses a suspended agent or repeats the old event after a partial grant changed the reason
it("reads the current suspension after a partial grant without relying on the old event", async () => {
  const { deps, app, owner, roomId, agentId, member, sales, pricing, headers, path } = await scenario();
  expect((await editAgent(deps, owner, agentId, { ...atlas, collectionIds: [sales, pricing] })).ok).toBe(true);
  expect((await grantAccess(deps, owner, { collectionId: sales, userId: member.userId })).ok).toBe(true);
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  expect(events.ok && events.value.events.filter((event) => event.type === "agent.suspended")).toHaveLength(1);

  const response = await app.request(path, { headers });

  expect(response.status).toBe(200);
  expect(await expectJson(response, 200, RoomAgentKnowledgeResponse)).toEqual({
    agents: [
      {
        agentId: toPublicId("agent", agentId),
        name: "Atlas",
        archived: false,
        status: "suspended",
        missingAccess: [
          {
            userId: toPublicId("user", member.userId),
            name: "Bruno",
            collections: [{ id: toPublicId("collection", pricing), name: "Pricing" }],
            hiddenCollectionCount: 0,
          },
        ],
      },
    ],
  });
});

// fails if: the review checks saved knowledge instead of the draft, or writes a version or events while previewing
it("previews proposed knowledge without saving it or writing in the Room", async () => {
  const { deps, app, owner, roomId, agentId, member, sales, pricing, headers } = await scenario();
  expect((await grantAccess(deps, owner, { collectionId: sales, userId: member.userId })).ok).toBe(true);
  expect((await editAgent(deps, owner, agentId, { ...atlas, collectionIds: [sales] })).ok).toBe(true);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });

  const response = await app.request(`/agents/${toPublicId("agent", agentId)}/knowledge-impact`, {
    method: "POST",
    headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
    body: JSON.stringify({ collectionIds: [toPublicId("collection", pricing)] }),
  });

  expect(response.status).toBe(200);
  expect(await expectJson(response, 200, AgentKnowledgeImpactResponse)).toEqual({
    rooms: [
      {
        id: toPublicId("room", roomId),
        name: "General",
        currentStatus: "active",
        status: "suspended",
        missingAccess: [
          {
            userId: toPublicId("user", member.userId),
            name: "Bruno",
            collections: [{ id: toPublicId("collection", pricing), name: "Pricing" }],
            hiddenCollectionCount: 0,
          },
        ],
      },
    ],
    otherRooms: 0,
  });
  const saved = await getAgent(deps, owner, agentId);
  expect(saved.ok && [saved.value.version, saved.value.collections]).toEqual([
    2,
    [{ id: sales, name: "Sales playbook" }],
  ]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

// fails if: hidden Collection ids/names reach a Room reader, or a forbidden preview discloses the agent
it("counts hidden knowledge for a member and refuses unauthorized or cross-workspace previews", async () => {
  const { deps, app, owner, agentId, member, pricing, path } = await scenario();
  expect((await editAgent(deps, owner, agentId, { ...atlas, collectionIds: [pricing] })).ok).toBe(true);
  const memberHeaders = await signIn(deps, "google", bruno);
  const hidden = await expectJson(await app.request(path, { headers: memberHeaders }), 200, RoomAgentKnowledgeResponse);
  expect(hidden.agents[0]?.missingAccess).toEqual([
    {
      userId: toPublicId("user", member.userId),
      name: "Bruno",
      collections: [],
      hiddenCollectionCount: 1,
    },
  ]);
  expect(JSON.stringify(hidden)).not.toContain(pricing);
  expect(JSON.stringify(hidden)).not.toContain("Pricing");
  const { owner: foreign } = await roomWithAgent(deps, {
    subject: "google-zed",
    email: "zed@globex.test",
    name: "Zed",
  });
  const foreignHeaders = await signIn(deps, "google", { subject: "google-zed", email: "zed@globex.test", name: "Zed" });
  expect(foreign.workspaceId).not.toBe(owner.workspaceId);
  const impactPath = `/agents/${toPublicId("agent", agentId)}/knowledge-impact`;
  for (const headers of [memberHeaders, foreignHeaders]) {
    const refusal = await expectJson(
      await app.request(impactPath, {
        method: "POST",
        headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
        body: JSON.stringify({ collectionIds: [] }),
      }),
      404,
      Problem,
    );
    expect(refusal.code).toBe("not_found");
  }
  expect((await expectJson(await app.request(path, { headers: foreignHeaders }), 404, Problem)).code).toBe("not_found");
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request(impactPath, { method: "POST" })).status).toBe(401);
  for (const line of deps.logger.lines) {
    expect(JSON.stringify(line)).not.toContain("Pricing");
    expect(JSON.stringify(line)).not.toContain("Bruno");
    expect(JSON.stringify(line)).not.toContain("Atlas");
  }
});

// fails if: an invalid preview bypasses the save's Collection limits, or a foreign Collection becomes visible
it("validates proposed knowledge using the save limits and refuses foreign Collections", async () => {
  const { deps, app, agentId, pricing, headers } = await scenario();
  const foreign = await roomWithAgent(deps, { subject: "google-zed", email: "zed@globex.test", name: "Zed" });
  const collection = await createCollection(deps, foreign.owner, { name: "Foreign secret", items: [] });
  if (!collection.ok) throw new Error(collection.error.code);
  const path = `/agents/${toPublicId("agent", agentId)}/knowledge-impact`;
  for (const body of [
    {},
    { collectionIds: [toPublicId("collection", pricing), toPublicId("collection", pricing)] },
    { collectionIds: [pricing] },
  ]) {
    expect(
      (
        await expectJson(
          await app.request(path, {
            method: "POST",
            headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
          400,
          Problem,
        )
      ).code,
    ).toBe("validation_failed");
  }
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
          body: JSON.stringify({ collectionIds: [toPublicId("collection", collection.value.id)] }),
        }),
        404,
        Problem,
      )
    ).code,
  ).toBe("not_found");
});

// fails if: a Room denial cannot use the request logger, or an archived agent is mistaken for a hidden resource
it("returns 404 to a non-member and 409 when an editor previews an archived agent", async () => {
  const { deps, app, owner, agentId, headers, path } = await scenario();
  const outside = await signIn(deps, "google", { subject: "google-cal", email: "cal@acme.test", name: "Cal" });
  await joinWorkspace(deps, outside, owner.workspaceId, "member");
  expect((await expectJson(await app.request(path, { headers: outside }), 404, Problem)).code).toBe("not_found");
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
  const response = await app.request(`/agents/${toPublicId("agent", agentId)}/knowledge-impact`, {
    method: "POST",
    headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
    body: JSON.stringify({ collectionIds: [] }),
  });
  expect((await expectJson(response, 409, Problem)).code).toBe("agent_archived");
});

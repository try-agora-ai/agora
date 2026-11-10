import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools } from "../../testing/tools.ts";
import {
  classifyToolOperations,
  createCollection,
  createTool,
  grantAccess,
  linkCollection,
  revokeAccess,
} from "../library/index.ts";
import { canRunAnswerFor } from "../policy/index.ts";
import {
  changeMemberRole,
  findPermissionsVersion,
  listRoomEvents,
  postMessage,
  removeRoomMember,
  requireRoomAccess,
} from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const SERVER = "https://mcp.requester.test/mcp";
const TOKEN = "requester-fake-token";
const RESULT = "external-result-canary";

// fails if: an offered closure reaches either external port after the requester was removed, or denies a requester
// still allowed by canRunAnswerFor (including a suspended member and an Owner outside the Room).
it.each(["operation", "search"] as const)("an offered %s uses the requester's current authorization", async (kind) => {
  // The removed case is separate below so that every allowed control runs even on the broken implementation.
  await checkRequester(kind, "active");
});

it.each(["operation", "search"] as const)("a removed requester cannot use an offered %s", async (kind) => {
  await checkRequester(kind, "removed");
});

it.each(["operation", "search"] as const)("a suspended requester can still use an offered %s", async (kind) => {
  await checkRequester(kind, "suspended");
});

it.each(["operation", "search"] as const)("an Owner outside the Room can still use an offered %s", async (kind) => {
  await checkRequester(kind, "owner");
});

async function checkRequester(kind: "operation" | "search", mode: "active" | "removed" | "suspended" | "owner") {
  const server = new FakeToolServer();
  server.serve(SERVER, TOKEN, [
    { name: "search", description: null, inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  server.willAnswer(SERVER, "search", { text: RESULT, isError: false });
  const deps = makeTestDeps({ toolServer: server });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const requester = mode === "owner" ? owner : member;
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Handbook", kind: "notion" });
  deps.libraryIndex.addDocument(dataSourceId, { documentId: "handbook", title: "Handbook", text: RESULT });
  const collection = await createCollection(deps, owner, { name: "Handbook", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect((await grantAccess(deps, owner, { collectionId: collection.value.id, userId: member.userId })).ok).toBe(true);
  expect(
    (await linkCollection(deps, owner, { roomId, collectionId: collection.value.id, eventId: randomUUID() })).ok,
  ).toBe(true);
  const created = await createTool(deps, owner, {
    name: "Tracker",
    serverUrl: SERVER,
    token: TOKEN,
    accountName: "shared",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  expect(
    (
      await classifyToolOperations(deps, owner, {
        toolId: created.value.id,
        operations: [{ name: "search", access: "read" }],
      })
    ).ok,
  ).toBe(true);
  await giveAtlasTools(deps, owner, agentId, [created.value.id]);
  if (mode === "owner") {
    expect(
      (await changeMemberRole(deps, owner, { roomId, userId: member.userId, role: "admin", eventId: randomUUID() })).ok,
    ).toBe(true);
  }
  const message = await postMessage(deps, requester, { roomId, eventId: randomUUID(), text: "Look up the handbook" });
  if (!message.ok) throw new Error(message.error.code);
  const [run] = await queueRuns(deps, requester, { roomId, triggerSeq: message.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("No run queued");
  expect((await changeRunState(deps, requester, { runId: run.runId, status: "working" })).ok).toBe(true);
  const begun = await beginGeneration(deps, requester, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const version = await findPermissionsVersion(deps.db, requester, roomId);
  const offered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      {
        tool: kind === "operation" ? "tracker__search" : "search_library",
        args: { query: RESULT },
        before: async () => {
          offered.resolve();
          await resume.promise;
        },
      },
    ],
    (outputs) => outputs.join("\n"),
  );
  const generating = generateRunReply({ ...deps, agentRuntime: runtime }, requester, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2000, maxMs: 600000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1800000, maxCostMicroUsd: 5000000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    unknownUsageCalls: 0,
    onSpent: () => undefined,
    onProgress: () => undefined,
  });
  // Attach both handlers immediately: a secure abort is an allowed outcome of the generation, not an unhandled rejection.
  const settled = generating.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  try {
    await offered.promise;
    expect(runtime.toolsOffered).toEqual([["search_library", "tracker__search", "wait_for_run"]]);
    if (mode === "removed" || mode === "owner") {
      expect(
        (await removeRoomMember(deps, owner, { roomId, userId: requester.userId, eventId: randomUUID() })).ok,
      ).toBe(true);
    } else if (mode === "suspended") {
      expect(await revokeAccess(deps, owner, { collectionId: collection.value.id, userId: requester.userId })).toEqual({
        ok: true,
        value: { revoked: true, suspended: 1 },
      });
    }
    const access = await requireRoomAccess(deps, requester, roomId, canRunAnswerFor);
    expect(access.ok).toBe(mode !== "removed");
    if (mode === "owner" && access.ok) expect(access.value.membership).toBe(null);
    if (mode === "suspended" && access.ok) expect(access.value.membership?.status).toBe("suspended");
    expect(await findPermissionsVersion(deps.db, requester, roomId)).toBe(version);
  } finally {
    resume.resolve();
  }
  const generated = await settled;
  const calls =
    kind === "operation"
      ? server.requests.filter((request) => request.kind === "call").length
      : deps.libraryIndex.searches.length;
  // Even after an aborted attempt, a delayed post must still meet the real final gate.
  const post = await postRunReply(deps, requester, {
    runId: run.runId,
    text: RESULT,
    permissionsVersion: begun.value.permissionsVersion,
  });
  expect(post.ok && post.value.outcome).toBe(mode === "removed" ? "requester_lost_access" : "posted");
  const events = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  if (!events.ok) throw new Error(events.error.code);
  expect(
    events.value.events.filter((event) => event.type === "message.posted" && event.author.type === "agent"),
  ).toHaveLength(mode === "removed" ? 0 : 1);
  expect(calls).toBe(mode === "removed" ? 0 : 1);
  if (mode !== "removed") {
    expect(
      "value" in generated &&
        generated.value.ok &&
        generated.value.value.kind === "finished" &&
        generated.value.value.text,
    ).toContain(RESULT);
  } else {
    expect(generated).toEqual({ error: new Error("The Room of a run was not found") });
  }
}

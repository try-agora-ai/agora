import { expect, it, vi } from "vitest";
import * as api from "./api.ts";

type Reading = { name: string; read: (client: api.ApiClient, signal?: AbortSignal) => Promise<unknown> };
const readings: Reading[] = [
  { name: "session", read: api.fetchMe },
  { name: "Rooms", read: api.fetchRooms },
  { name: "Room detail", read: (c, s) => api.fetchRoom(c, "room_a", s) },
  { name: "run attention", read: (c, s) => api.fetchRunsNeedingAttention(c, "room_a", s) },
  { name: "history", read: (c, s) => api.fetchRoomEvents(c, "room_a", {}, s) },
  { name: "Room candidates", read: (c, s) => api.fetchRoomCandidates(c, "room_a", s) },
  { name: "citation states", read: (c, s) => api.fetchCitationStates(c, "room_a", [1], s) },
  { name: "Room Collections", read: (c, s) => api.fetchRoomCollections(c, "room_a", s) },
  { name: "linkable Collections", read: (c, s) => api.fetchLinkableCollections(c, "room_a", s) },
  { name: "all Rooms", read: api.fetchAllRooms },
  { name: "access log", read: (c, s) => api.fetchAccessLog(c, {}, s) },
  { name: "Runs", read: (c, s) => api.fetchWorkspaceRuns(c, { from: "2026-10-01T00:00:00.000Z" }, s) },
  { name: "Run detail", read: (c, s) => api.fetchWorkspaceRun(c, "run_a", s) },
  { name: "members", read: api.fetchMembers },
  { name: "invite preview", read: (c, s) => api.previewInvite(c, "private-token", s) },
  { name: "sign-in people", read: api.fetchSignInPeople },
  { name: "agents", read: api.fetchAgents },
  { name: "models", read: api.fetchModels },
  { name: "model settings", read: api.fetchModelSettings },
  { name: "agent Rooms", read: (c, s) => api.fetchAgentRooms(c, "agent_a", s) },
  { name: "Collections", read: api.fetchCollections },
  { name: "Collection detail", read: (c, s) => api.fetchCollection(c, "collection_a", s) },
  { name: "Collection Rooms", read: (c, s) => api.fetchCollectionRooms(c, "collection_a", s) },
  { name: "data sources", read: api.fetchDataSources },
  { name: "nodes", read: (c, s) => api.fetchNodes(c, "source_a", undefined, undefined, s) },
  { name: "grants", read: (c, s) => api.fetchGrants(c, "collection_a", s) },
  { name: "Connections", read: api.fetchConnections },
  { name: "sync", read: (c, s) => api.fetchConnectionSync(c, "connection_a", s) },
  { name: "roots", read: (c, s) => api.fetchConnectionRoots(c, "connection_a", s) },
  { name: "files", read: api.fetchLibraryFiles },
  {
    name: "children",
    read: (c, s) => api.fetchConnectionChildren(c, "connection_a", { id: "node_a", kind: "folder" }, s),
  },
  { name: "documents", read: (c, s) => api.fetchConnectionDocuments(c, "connection_a", { list: "cut", limit: 3 }, s) },
  { name: "Tools", read: api.fetchTools },
  { name: "Tool detail", read: (c, s) => api.fetchTool(c, "tool_a", s) },
  { name: "agent Tool choices", read: api.fetchAgentToolChoices },
];

// fails if: any reading helper drops the caller's signal before the real HTTP transport
it.each(readings)("$name cancels the transport and settles when its caller aborts", async ({ read }) => {
  let transport: AbortSignal | null | undefined;
  const client = api.createApiClient({
    fetch: (_input, init) => {
      transport = init?.signal;
      return Promise.withResolvers<Response>().promise;
    },
  });
  const controller = new AbortController();
  const done = read(client, controller.signal);
  controller.abort();
  expect(transport?.aborted).toBe(true);
  await expect(done).resolves.toEqual({ ok: false, failure: "unreachable" });
});

// fails if: one reading endpoint bypasses the default deadline, including the read-only POST invite preview
it.each(readings)("$name has a deadline without caller options", async ({ read }) => {
  vi.useFakeTimers();
  try {
    const client = api.createApiClient({ fetch: () => Promise.withResolvers<Response>().promise });
    let shown: unknown = "waiting";
    const done = read(client).then((result) => {
      shown = result;
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(shown).toEqual({ ok: false, failure: "unreachable" });
    await done;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

// fails if: a reading already cancelled by its owner still starts an HTTP request
it("an already aborted reading never reaches the network", async () => {
  const requests: string[] = [];
  const client = api.createApiClient({
    fetch: async (input) => {
      requests.push(String(input));
      return new Response("{}");
    },
  });
  const controller = new AbortController();
  controller.abort();
  await expect(api.fetchMe(client, controller.signal)).resolves.toEqual({ ok: false, failure: "unreachable" });
  expect(requests).toEqual([]);
});

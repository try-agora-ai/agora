import type { RoomEvent } from "@agora/contracts";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { useRoomAgentKnowledge } from "@/hooks/use-room-agent-knowledge.ts";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AgentKnowledgeImpact } from "./agent-knowledge-impact.tsx";
import { RoomAgentSuspension } from "./room-agent-suspension.tsx";

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const OTHER = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const COLLECTION = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a1";
const EVENTS: RoomEvent[] = [];
const failureText = () => "Couldn't read current access.";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Holds decoding at the network edge, after the HTTP response and before the client's real schema validation. */
function network(routes: Parameters<typeof fakeApiFetch>[0], gates: Map<number, Promise<void>> = new Map()) {
  const api = fakeApiFetch(routes);
  const decoded: number[] = [];
  const decoding: number[] = [];
  let index = 0;
  const client = createApiClient({
    fetch: async (input, init) => {
      const call = index++;
      const response = await api.fetch(input, init);
      const json = response.json.bind(response);
      const arrayBuffer = response.arrayBuffer.bind(response);
      const decode = async <T,>(read: () => Promise<T>) => {
        decoding.push(call);
        await gates.get(call);
        const body = await read();
        decoded.push(call);
        return body;
      };
      response.json = () => decode(json);
      response.arrayBuffer = () => decode(arrayBuffer);
      return response;
    },
  });
  return { client, api, decoded, decoding };
}

// fails if: an obsolete Room read can restore data after decoding finally finishes, or a retry keeps a stale error
it("invalidates an old Room read while its response is still decoding and recovers from 404", async () => {
  const gate = deferred();
  const { client, api, decoded, decoding } = network(
    {
      [`/api/rooms/${ROOM}/agent-knowledge`]: [
        {
          status: 200,
          body: {
            agents: [{ agentId: AGENT, name: "Obsolete Atlas", archived: false, status: "active", missingAccess: [] }],
          },
        },
        {
          status: 200,
          body: {
            agents: [{ agentId: AGENT, name: "Current Atlas", archived: false, status: "active", missingAccess: [] }],
          },
        },
      ],
      [`/api/rooms/${OTHER}/agent-knowledge`]: [
        { status: 404, body: {} },
        { status: 200, body: { agents: [] } },
        { status: 404, body: {} },
      ],
    },
    new Map([[0, gate.promise]]),
  );
  const { result, rerender } = renderHook(
    ({ roomId, open }) =>
      useRoomAgentKnowledge({
        client,
        roomId,
        open,
        events: EVENTS,
        failureText,
        onSignedOut: () => undefined,
      }),
    { initialProps: { roomId: ROOM, open: true } },
  );
  expect(result.current.pending).toBe(true);
  await waitFor(() => expect(decoding).toContain(0));
  rerender({ roomId: OTHER, open: true });
  await waitFor(() => expect(result.current.error).toBe("Couldn't read current access."));
  await act(async () => {
    gate.resolve();
    await waitFor(() => expect(decoded).toContain(0));
  });
  expect(result.current.knowledge).toBeNull();
  act(() => {
    void result.current.refresh();
  });
  await waitFor(() => expect(result.current.knowledge).toEqual({ agents: [] }));
  expect(result.current.error).toBeNull();
  expect(result.current.pending).toBe(false);
  act(() => {
    void result.current.refresh();
  });
  await waitFor(() => expect(result.current.error).toBe("Couldn't read current access."));
  rerender({ roomId: ROOM, open: true });
  await waitFor(() => expect(result.current.knowledge?.agents[0]?.name).toBe("Current Atlas"));
  expect(result.current.error).toBeNull();
  rerender({ roomId: ROOM, open: false });
  expect(result.current.knowledge).toBeNull();
  expect(result.current.pending).toBe(false);
  act(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(api.requests).toHaveLength(5);
});

// fails if: changing the proposed selection leaves the previous Room names visible or accepts a decoded old response
it("clears a decoded preview on draft change and ignores its late replacement", async () => {
  const gate = deferred();
  const { client, decoded, decoding } = network(
    {
      [`POST /api/agents/${AGENT}/knowledge-impact`]: [
        {
          status: 200,
          body: {
            rooms: [{ id: ROOM, name: "First Room", currentStatus: "active", status: "active", missingAccess: [] }],
            otherRooms: 0,
          },
        },
        {
          status: 200,
          body: {
            rooms: [
              { id: ROOM, name: "Obsolete Room", currentStatus: "active", status: "suspended", missingAccess: [] },
            ],
            otherRooms: 0,
          },
        },
        { status: 200, body: { rooms: [], otherRooms: 0 } },
        { status: 404, body: {} },
        { status: 200, body: { rooms: [], otherRooms: 1 } },
      ],
    },
    new Map([[1, gate.promise]]),
  );
  const props = { client, agentId: AGENT, agentName: "Atlas", failureText, onSignedOut: () => undefined };
  const { rerender } = render(<AgentKnowledgeImpact {...props} collectionIds={[COLLECTION]} />);
  expect(await screen.findByText("1 Room includes Atlas.")).toBeVisible();
  rerender(<AgentKnowledgeImpact {...props} collectionIds={[]} />);
  expect(await screen.findByRole("status")).toHaveTextContent("Reading impact…");
  await waitFor(() => expect(decoding).toContain(1));
  expect(screen.queryByText("First Room")).toBeNull();
  rerender(<AgentKnowledgeImpact {...props} collectionIds={[COLLECTION]} />);
  expect(await screen.findByText("No Room includes this agent yet.")).toBeVisible();
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByText(/other Room/)).toBeNull();
  await act(async () => {
    gate.resolve();
    await waitFor(() => expect(decoded).toContain(1));
  });
  expect(screen.queryByText("Obsolete Room")).toBeNull();
  expect(screen.getByText("No Room includes this agent yet.")).toBeVisible();
  rerender(<AgentKnowledgeImpact {...props} collectionIds={[]} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't read current access.");
  rerender(<AgentKnowledgeImpact {...props} collectionIds={[COLLECTION]} />);
  expect(await screen.findByText("1 Room includes Atlas.")).toBeVisible();
  expect(screen.getByText("1 other Room you're not in.")).toBeVisible();
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: either read treats an expired session as ordinary failure or keeps private names
it("ends the session on 401 for both the Room read and the proposed impact", async () => {
  let ended = 0;
  const onSignedOut = () => {
    ended += 1;
  };
  const { client } = network({
    [`/api/rooms/${ROOM}/agent-knowledge`]: { status: 401, body: {} },
    [`POST /api/agents/${AGENT}/knowledge-impact`]: { status: 401, body: {} },
  });
  const { result } = renderHook(() =>
    useRoomAgentKnowledge({ client, roomId: ROOM, open: true, events: EVENTS, failureText, onSignedOut }),
  );
  render(
    <AgentKnowledgeImpact
      client={client}
      agentId={AGENT}
      agentName="Atlas"
      collectionIds={[]}
      failureText={failureText}
      onSignedOut={onSignedOut}
    />,
  );
  await waitFor(() => expect(ended).toBe(2));
  expect(result.current.knowledge).toBeNull();
  expect(result.current.error).toBeNull();
  expect(screen.queryByText("Couldn't read current access.")).toBeNull();
});

// fails if: a read-only composition offers an action without its request dispatcher
it("shows the current missing access without an action when no request dispatcher is provided", () => {
  const userId = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
  render(
    <RoomAgentSuspension
      userId={userId}
      agent={{
        agentId: AGENT,
        name: "Atlas",
        archived: false,
        status: "suspended",
        missingAccess: [{ userId, name: "Bruno", collections: [], hiddenCollectionCount: 1 }],
      }}
    />,
  );
  expect(screen.getByText("Bruno can't read 1 Collection you can't view.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Request access" })).toBeNull();
});

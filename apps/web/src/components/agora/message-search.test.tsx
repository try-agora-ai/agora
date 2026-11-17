import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { MessageSearch, withAuthorFilter } from "./message-search.tsx";

// ADR-0125: the search page asks the API with the query as typed, filters included, and opens the Room of a result.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const FOUND = {
  status: 200,
  body: {
    messages: [
      {
        roomId: ROOM,
        roomName: "weekly-sync",
        roomArchived: false,
        seq: 4,
        author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Atlas" },
        createdAt: "2026-11-12T10:00:00.000Z",
        snippet: "# The launch plan\n**is** ready",
      },
    ],
  },
};

// fails if: the chips do not put the author filter in the query, or the result does not open its Room
it("searches with the author filter of the chips and opens the Room of a result", async () => {
  const api = fakeApiFetch({
    "/api/search/messages?q=launch+is%3Aagent": FOUND,
    "/api/search/messages?q=launch": { status: 200, body: { messages: [] } },
  });
  const onOpenRoom = vi.fn();
  render(
    <MessageSearch
      client={createApiClient({ fetch: api.fetch })}
      initialQuery="launch"
      onOpenRoom={onOpenRoom}
      onSignedOut={() => undefined}
    />,
  );
  expect(await screen.findByText("No messages match “launch” in the Rooms you're in.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Agents" }));
  expect(screen.getByRole("searchbox", { name: "Search messages" })).toHaveValue("launch is:agent");
  // The preview reads as text, without the Markdown of the message.
  fireEvent.click(await screen.findByRole("button", { name: /The launch plan is ready/ }));
  expect(onOpenRoom).toHaveBeenCalledWith(ROOM);
});

// fails if: a failed search reads as no results
it("says a search that failed", async () => {
  const api = fakeApiFetch({ "/api/search/messages?q=launch": { status: 500, body: {} } });
  render(
    <MessageSearch
      client={createApiClient({ fetch: api.fetch })}
      initialQuery="launch"
      onOpenRoom={() => undefined}
      onSignedOut={() => undefined}
    />,
  );
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't search. Try again."));
});

it.each([
  ["launch", "is:agent", "launch is:agent"],
  ["launch is:agent", "is:person", "launch is:person"],
  ["from:bea is:person launch", "", "from:bea launch"],
])("%s with %s reads %s", (query, filter, expected) => {
  expect(withAuthorFilter(query, filter)).toBe(expected);
});

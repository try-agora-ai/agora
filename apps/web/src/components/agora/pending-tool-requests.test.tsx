import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { PendingToolRequests } from "./pending-tool-requests.tsx";

// #1405: in Manage, the Owner's list of the agents' pending requests for a Tool, without the reason (the Room's), with
// Give and Decline; nothing at all when there is none.

const REQUEST = "toolrequest_0199e5c2-7f3a-7b4c-8d5e-6f708192a002";
const pending = {
  id: REQUEST,
  agent: { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a003", name: "Atlas" },
  tool: { id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a004", name: "GitHub" },
  room: { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a001", name: "Launch" },
  createdAt: "2026-11-29T09:41:00.000Z",
};

function renderList(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  render(<PendingToolRequests client={createApiClient({ fetch: api.fetch })} onSignedOut={() => undefined} />);
  return api;
}

// fails if: the Owner does not see who asks for what and where, or Give does not send the acceptance and leave the list
it("lists each pending request with its Room, and Give takes it out of the list", async () => {
  const api = renderList({
    "/api/tool-requests": [
      { status: 200, body: { requests: [pending] } },
      { status: 200, body: { requests: [] } },
    ],
    [`POST /api/tool-requests/${REQUEST}/decision`]: { status: 200, body: { status: "accepted" } },
  });

  const list = await screen.findByRole("region", { name: "Tool requests" });
  expect(within(list).getByText("Atlas asks for GitHub")).toBeTruthy();
  expect(within(list).getByText("in Launch")).toBeTruthy();
  fireEvent.click(within(list).getByRole("button", { name: "Give GitHub to Atlas" }));

  await screen.findByText("Gave GitHub to Atlas.");
  expect(api.bodies).toEqual([{ decision: "accept" }]);
  await waitFor(() => expect(screen.queryByText("Atlas asks for GitHub")).toBeNull());
});

// fails if: an empty list, or one the API refuses, shows a section anyway
it("shows nothing when no request waits", async () => {
  const api = renderList({ "/api/tool-requests": { status: 200, body: { requests: [] } } });

  await expect.poll(() => api.requests).toEqual(["GET /api/tool-requests"]);
  expect(screen.queryByRole("region", { name: "Tool requests" })).toBeNull();
});

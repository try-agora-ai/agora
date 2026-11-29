import type { RoomToolRequestsResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ToolRequestCard } from "./tool-request-card.tsx";

// #1405: the card of an agent's request for a Tool: the Tool and why, read from the API by who may see it; Give and
// Decline only for an Owner, and the decision once made.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a001";
const REQUEST = "toolrequest_0199e5c2-7f3a-7b4c-8d5e-6f708192a002";
const LIST = `/api/tool-requests/room/${ROOM}`;
const DECIDE = `POST /api/tool-requests/${REQUEST}/decision`;

const pending: RoomToolRequestsResponse["requests"][number] = {
  id: REQUEST,
  agent: { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a003", name: "Atlas" },
  tool: { id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a004", name: "GitHub" },
  reason: "To open the pull request the Room asked for.",
  status: "pending",
  decidedBy: null,
  createdAt: "2026-11-29T09:41:00.000Z",
};
const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a005", name: "Ada" };

function renderCard(routes: Parameters<typeof fakeApiFetch>[0], decisions = 0) {
  const api = fakeApiFetch(routes);
  let signouts = 0;
  render(
    <ToolRequestCard
      toolRequestId={REQUEST}
      roomId={ROOM}
      decisions={decisions}
      client={createApiClient({ fetch: api.fetch })}
      onSignedOut={() => {
        signouts += 1;
      }}
    />,
  );
  return { api, signouts: () => signouts };
}

// fails if: an Owner does not see the Tool, the reason and both choices, or the choice is not sent and shown
it("an Owner reads the request, gives the Tool, and the card says who gave it", async () => {
  const { api } = renderCard({
    [LIST]: [
      { status: 200, body: { requests: [pending], canDecide: true } },
      { status: 200, body: { requests: [{ ...pending, status: "accepted", decidedBy: ADA }], canDecide: true } },
    ],
    [DECIDE]: { status: 200, body: { status: "accepted" } },
  });

  expect(await screen.findByText("Atlas asks for GitHub")).toBeTruthy();
  expect(screen.getByText("To open the pull request the Room asked for.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Give GitHub" }));

  expect(await screen.findByText("Given by Ada")).toBeTruthy();
  expect(api.bodies).toEqual([{ decision: "accept" }]);
  expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
});

// fails if: a person who does not decide gets the choices, or the card says anything to who may not see it
it("a member reads it without choices, and who may not see it sees nothing", async () => {
  renderCard({ [LIST]: { status: 200, body: { requests: [pending], canDecide: false } } });

  expect(await screen.findByText("Waiting for an Owner")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Give GitHub" })).toBeNull();
});

it("who may not see the request sees nothing of it", async () => {
  const { api } = renderCard({ [LIST]: { status: 200, body: { requests: [], canDecide: false } } });

  await waitFor(() => expect(api.requests).toEqual([`GET ${LIST}`]));
  expect(screen.queryByText(/asks for/)).toBeNull();
});

// fails if: a refusal of the decision, as one already made elsewhere, is not said
it("a decision made elsewhere is said, and the card shows it", async () => {
  renderCard({
    [LIST]: [
      { status: 200, body: { requests: [pending], canDecide: true } },
      { status: 200, body: { requests: [{ ...pending, status: "declined", decidedBy: ADA }], canDecide: true } },
    ],
    [`${DECIDE}`]: {
      status: 409,
      body: {
        type: "about:blank",
        status: 409,
        code: "tool_request_decided",
        title: "Already decided",
        detail: "Someone decided this request already.",
      },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Decline" }));

  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Someone decided this request already.");
  expect(await screen.findByText("Declined by Ada")).toBeTruthy();
});

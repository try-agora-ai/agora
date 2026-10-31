import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #626: the run paused for the own account of who asked for it, on a personal Tool they have not connected.

const ANA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ana Souza", email: "ana@example.com" };
const BRUNO = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Bruno Lima", email: "bruno@example.com" };
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const TOOL = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";
const AT = "2026-10-26T14:02:00.000Z";
const decisionPath = `POST /api/rooms/${ROOM}/approvals/${APPROVAL}/decision`;
const envelope = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: AT,
});
const message = {
  ...envelope(1),
  type: "message.posted",
  author: { type: "user", id: ANA.id },
  payload: {
    text: "@Atlas what is open?",
    mentions: [{ type: "agent", id: AGENT }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: AGENT }],
  },
};
const paused = {
  ...envelope(2),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: AGENT, triggerSeq: 1, status: "awaiting_approval" },
};
const requested = {
  ...envelope(3),
  type: "approval.requested",
  author: { type: "agent", id: AGENT },
  payload: {
    approvalId: APPROVAL,
    runId: RUN,
    requestedBy: ANA.id,
    toolId: TOOL,
    toolName: "GitHub",
    operation: "list_issues",
    args: {},
    expiresAt: "2026-10-27T14:02:00.000Z",
    accountOwner: ANA.id,
    needsAccount: true,
  },
};

function setup(user: typeof ANA, routes: Parameters<typeof fakeApiFetch>[0] = {}) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events: [message, paused, requested], lastSeq: 3 } },
    ...routes,
  });
  const navigated: string[] = [];
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      navigate={(url) => navigated.push(url)}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt: AT,
        members: [
          { userId: ANA.id, name: ANA.name, role: "member" },
          { userId: BRUNO.id, name: BRUNO.name, role: "member" },
        ],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { api, navigated };
}

// fails if: who asked for the run cannot connect their account from the Room, or is offered Approve and Decline
it("who asked for the run connects their own account from the card", async () => {
  const { api, navigated } = setup(ANA, {
    [`POST /api/me/tools/${TOOL}/connect`]: {
      status: 200,
      body: { authorizationUrl: "https://github.test/authorize?state=s1" },
    },
  });

  const card = await screen.findByRole("article", { name: "Atlas account request" });
  expect(within(card).getByText("Waiting for an account")).toBeVisible();
  expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: "Connect your account" }));

  await waitFor(() => expect(navigated).toEqual(["https://github.test/authorize?state=s1"]));
  expect(api.requests.filter((call) => call.startsWith("POST"))).toEqual([`POST /api/me/tools/${TOOL}/connect`]);
});

// fails if: dismissing sends anything but a decline of the request
it("who asked for the run dismisses the request, which declines it", async () => {
  const { api } = setup(ANA, {
    [decisionPath]: { status: 204, body: null },
    [`/api/rooms/${ROOM}/events?after=3`]: { status: 200, body: { events: [], lastSeq: 3 } },
  });

  const card = await screen.findByRole("article", { name: "Atlas account request" });
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(api.requests.filter((call) => call === decisionPath)).toHaveLength(1));
  expect(api.bodies).toEqual([{ eventId: expect.any(String), decision: "decline" }]);
});

// fails if: another member can connect or dismiss someone else's request, or does not see what the run waits for
it("another member sees the run wait for the account, without an action", async () => {
  setup(BRUNO);

  const card = await screen.findByRole("article", { name: "Atlas account request" });
  expect(
    within(card).getByText("GitHub acts with Ana Souza's own account. Waiting for them to connect it."),
  ).toBeVisible();
  expect(within(card).queryAllByRole("button")).toEqual([]);
});

// fails if: the run's label beside the mention says it awaits an approval when it waits for an account
it("the run's label says it is waiting for an account", async () => {
  setup(BRUNO);

  const bubble = (await screen.findByTestId("message-text")).closest("article");
  if (!bubble) throw new Error("Missing request bubble");
  await waitFor(() => expect(within(bubble).getByText("Waiting for an account")).toBeVisible());
  expect(within(bubble).queryByText("Awaiting approval")).toBeNull();
});

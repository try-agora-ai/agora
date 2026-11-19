import { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #626: the run paused for the own account of who asked for it, on a personal Tool they have not connected.

beforeEach(() => vi.stubEnv("TZ", "UTC"));
afterEach(() => vi.unstubAllEnvs());

const ANA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ana Souza",
  email: "ana@example.com",
  photoVersion: null,
};
const BRUNO = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
  name: "Bruno Lima",
  email: "bruno@example.com",
  photoVersion: null,
};
const STRANGER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const TOOL = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";
const AT = "2026-10-26T14:02:00.000Z";
const LATER = "2026-10-26T14:05:00.000Z";
const decisionPath = `POST /api/rooms/${ROOM}/approvals/${APPROVAL}/decision`;
const connectPath = `POST /api/me/tools/${TOOL}/connect`;
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`;
const envelope = (seq: number, createdAt = AT) => ({ seq, eventId: eventId(seq), createdAt });
const mention = (seq: number) => ({
  ...envelope(seq),
  type: "message.posted",
  author: { type: "user", id: ANA.id },
  payload: {
    text: "@Atlas what is open?",
    mentions: [{ type: "agent", id: AGENT }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: AGENT }],
  },
});
const requestOf = (seq: number, runId: string, approvalId: string, changes: Record<string, unknown> = {}) => ({
  ...envelope(seq),
  type: "approval.requested",
  author: { type: "agent", id: AGENT },
  payload: {
    approvalId,
    runId,
    requestedBy: ANA.id,
    toolId: TOOL,
    toolName: "GitHub",
    operation: "list_issues",
    args: {},
    expiresAt: "2026-10-27T14:02:00.000Z",
    accountOwner: ANA.id,
    needsAccount: true,
    ...changes,
  },
});
const stateOf = (seq: number, runId: string, triggerSeq: number, status: string) => ({
  ...envelope(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId, agentId: AGENT, triggerSeq, status },
});
/** An event of the request, after it, at 2:05 PM. */
const after = (seq: number, type: string, author: unknown, payload: Record<string, unknown> = {}) => ({
  ...envelope(seq, LATER),
  type,
  author,
  payload: { approvalId: APPROVAL, runId: RUN, ...payload },
});
const BASE = [mention(1), requestOf(2, RUN, APPROVAL), stateOf(3, RUN, 1, "awaiting_approval")];
const problem = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail: "Server detail" },
});

function setup(
  user: typeof ANA,
  {
    events = BASE,
    routes = {},
    members = [
      { userId: ANA.id, name: ANA.name, role: "member" as const },
      { userId: BRUNO.id, name: BRUNO.name, role: "member" as const },
    ],
  }: {
    events?: unknown[];
    routes?: Parameters<typeof fakeApiFetch>[0];
    members?: Array<{ userId: string; name: string; role: "member" }>;
  } = {},
) {
  const stored = RoomEvent.array().parse(events);
  const reactionSeqs = stored
    .filter((event) => event.type === "message.posted")
    .map((event) => event.seq)
    .join(",");
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/reactions?seqs=${reactionSeqs}`]: {
      status: 200,
      body: { lastSeq: stored.at(-1)?.seq ?? 0, reactions: [] },
    },
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    ...routes,
  });
  const navigated: string[] = [];
  const signedOut = vi.fn();
  const live = fakeRealtime();
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      navigate={(url) => navigated.push(url)}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt: AT,
        members,
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={signedOut}
      onRemoved={() => undefined}
    />,
  );
  const card = () => screen.findByRole("article", { name: "Atlas account request" });
  return { api, navigated, signedOut, live, card };
}

// fails if: the pending request is not set apart, misses who asked, when, the Tool, its deadline or what to do, shows
// an alert with nothing to say, or offers Approve and Decline
it("who asked for the run sees the pending request and what connecting does", async () => {
  const { card } = setup(ANA);

  const shown = await card();

  expect(shown).toHaveAttribute("data-state", "pending");
  expect(within(shown).getByText("Waiting for an account").closest("[data-look]")).toHaveAttribute(
    "data-look",
    "accent",
  );
  expect(within(shown).getByText("needs an account")).toBeVisible();
  expect(within(shown).getByText("Asked by Ana Souza at 2:02 PM")).toBeVisible();
  expect(within(shown).getByText("GitHub")).toBeVisible();
  expect(within(shown).getByText("list_issues")).toBeVisible();
  expect(
    within(shown).getByText(
      "GitHub acts with your own account, which you haven't connected. Connect it and Atlas goes on.",
    ),
  ).toBeVisible();
  expect(within(shown).getByRole("status")).toHaveTextContent("Expires on Oct 27 at 2:02 PM");
  expect(within(shown).queryByRole("alert")).toBeNull();
  expect(
    within(shown)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Dismiss", "Connect your account"]);
});

// fails if: connecting does not go to the Tool's server once, or lets a second action start meanwhile
it("connecting goes to the Tool's sign-in, once", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, navigated, card } = setup(ANA, { routes: { [connectPath]: held.promise } });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Connect your account" }));

  await waitFor(() => expect(within(shown).getByRole("button", { name: "Dismiss" })).toBeDisabled());
  expect(within(shown).getByRole("button", { name: "Connect your account" })).toHaveAttribute("aria-busy", "true");
  await act(async () => held.resolve({ status: 200, body: { authorizationUrl: "https://github.test/authorize?s=1" } }));
  expect(navigated).toEqual(["https://github.test/authorize?s=1"]);
  expect(api.requests.filter((call) => call.startsWith("POST"))).toEqual([connectPath]);
});

// fails if: a refused or failed start is not said, says the wrong thing, or leaves the buttons disabled
it.each([
  [problem(503, "provider_unavailable"), "GitHub can't be connected right now. Try again in a few minutes."],
  [new Error("offline"), "Couldn't start connecting. Try again."],
])("a start that does not go through says so and can be tried again (%#)", async (reply, text) => {
  const { navigated, card } = setup(ANA, { routes: { [connectPath]: reply } });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Connect your account" }));

  expect(await within(shown).findByRole("alert")).toHaveTextContent(text);
  expect(within(shown).getByRole("button", { name: "Connect your account" })).toBeEnabled();
  expect(navigated).toEqual([]);
});

// fails if: a new attempt keeps the alert of the last one, or dismissing lets a connection start meanwhile
it.each([
  ["Connect your account", connectPath],
  ["Dismiss", decisionPath],
])("a new attempt to %s clears the last alert and holds the other action", async (button, path) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { card } = setup(ANA, {
    routes: {
      [path]: [new Error("offline"), held.promise],
      [`/api/rooms/${ROOM}/events?after=3`]: { status: 200, body: { events: [], lastSeq: 3 } },
    },
  });
  const shown = await card();
  fireEvent.click(within(shown).getByRole("button", { name: button }));
  await within(shown).findByRole("alert");

  fireEvent.click(within(shown).getByRole("button", { name: button }));

  await waitFor(() => expect(within(shown).queryByRole("alert")).toBeNull());
  for (const each of within(shown).getAllByRole("button")) expect(each).toBeDisabled();
  await act(async () => held.resolve({ status: 503, body: null }));
});

// fails if: a session that ended while connecting or dismissing does not sign the person out
it.each([
  ["Connect your account", connectPath],
  ["Dismiss", decisionPath],
])("%s with an ended session signs out", async (button, path) => {
  const { signedOut, card } = setup(ANA, { routes: { [path]: { status: 401, body: null } } });

  fireEvent.click(within(await card()).getByRole("button", { name: button }));

  await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: dismissing sends anything but a decline, or the card does not show it dismissed, by whom and when
it.each([
  ["it is dismissed", { status: 204, body: null }, after(4, "approval.declined", { type: "user", id: ANA.id })],
  [
    "it was dismissed meanwhile",
    problem(409, "approval_not_pending"),
    after(4, "approval.declined", { type: "user", id: ANA.id }),
  ],
])("dismissing declines the request, and the card says %s", async (_, reply, declined) => {
  const { api, card } = setup(ANA, {
    routes: {
      [decisionPath]: reply,
      [`/api/rooms/${ROOM}/events?after=3`]: { status: 200, body: { events: [declined], lastSeq: 4 } },
    },
  });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(shown).toHaveAttribute("data-state", "dismissed"));
  expect(api.bodies).toEqual([{ eventId: expect.stringMatching(/^[0-9a-f-]{36}$/), decision: "decline" }]);
  expect(within(shown).getByRole("status")).toHaveTextContent(
    "Dismissed by Ana Souza at 2:05 PM · Atlas answers without GitHub",
  );
  expect(within(shown).queryByRole("alert")).toBeNull();
});

// fails if: a dismissal taken before the Room shows it says it failed, or lets the person act again meanwhile
it("a dismissal taken before the Room shows it waits without an alert", async () => {
  const { card } = setup(ANA, {
    routes: {
      [decisionPath]: { status: 204, body: null },
      [`/api/rooms/${ROOM}/events?after=3`]: { status: 200, body: { events: [], lastSeq: 3 } },
    },
  });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(within(shown).getByRole("button", { name: "Dismiss" })).toBeDisabled());
  await act(async () => undefined);
  expect(within(shown).queryByRole("alert")).toBeNull();
  expect(within(shown).getByRole("button", { name: "Connect your account" })).toBeDisabled();
});

// fails if: a dismissal that came after the request expired does not show it expired
it("a dismissal after the request expired shows it expired", async () => {
  const { card } = setup(ANA, {
    routes: {
      [decisionPath]: problem(409, "approval_expired"),
      [`/api/rooms/${ROOM}/events?after=3`]: {
        status: 200,
        body: { events: [after(4, "approval.expired", { type: "system" })], lastSeq: 4 },
      },
    },
  });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(shown).toHaveAttribute("data-state", "expired"));
});

// fails if: a dismissal whose answer did not arrive is not said, or a second try is a new decision
it("a dismissal that did not go through is said, and trying again sends the same decision", async () => {
  const { api, card } = setup(ANA, {
    routes: {
      [decisionPath]: [new Error("offline"), problem(404, "not_found")],
      [`/api/rooms/${ROOM}/events?after=3`]: { status: 200, body: { events: [], lastSeq: 3 } },
    },
  });
  const shown = await card();

  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));
  expect(await within(shown).findByRole("alert")).toHaveTextContent("Couldn't dismiss the request. Try again.");
  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(api.bodies).toHaveLength(2));
  expect(api.bodies[1]).toEqual(api.bodies[0]);
  expect(within(shown).getByRole("alert")).toHaveTextContent("Couldn't dismiss the request. Try again.");
});

// fails if: a dismissal whose Room could not be read again is not said, or the alert stays once the request is settled
it("a dismissal whose Room could not be read again says so, until the request is settled", async () => {
  const { live, card } = setup(ANA, {
    routes: {
      [decisionPath]: { status: 204, body: null },
      [`/api/rooms/${ROOM}/events?after=3`]: { status: 500, body: null },
    },
  });
  const shown = await card();
  await waitFor(() => expect(live.opened).toHaveLength(1));

  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));
  expect(await within(shown).findByRole("alert")).toHaveTextContent("Couldn't refresh the request.");
  await act(async () =>
    live.latest().emit("room.event", {
      roomId: ROOM,
      event: after(4, "approval.declined", { type: "user", id: ANA.id }),
    }),
  );

  await waitFor(() => expect(shown).toHaveAttribute("data-state", "dismissed"));
  expect(within(shown).queryByRole("alert")).toBeNull();
});

// fails if: a settled request misses its state, its look, who settled it and when, or still offers an action
it.each([
  [
    "connected",
    [after(4, "approval.approved", { type: "user", id: ANA.id })],
    "Connected",
    "secondary",
    "Ana Souza connected their account at 2:05 PM",
  ],
  [
    "connected, then done",
    [
      after(4, "approval.approved", { type: "user", id: ANA.id }),
      after(5, "action.finished", { type: "system" }, { status: "executed" }),
    ],
    "Connected",
    "secondary",
    "Ana Souza connected their account at 2:05 PM",
  ],
  [
    "dismissed",
    [after(4, "approval.declined", { type: "user", id: ANA.id })],
    "Dismissed",
    "outline",
    "Dismissed by Ana Souza at 2:05 PM · Atlas answers without GitHub",
  ],
  [
    "expired",
    [after(4, "approval.expired", { type: "system" })],
    "Expired",
    "outline",
    "Expired on Oct 27 at 2:02 PM · Atlas answers without GitHub",
  ],
  [
    "stopped by a member",
    [after(4, "approval.cancelled", { type: "system" }, { stoppedBy: BRUNO.id })],
    "Not needed",
    "outline",
    "Not needed: Bruno Lima stopped Atlas.",
  ],
  [
    "stopped by someone no longer in the Room",
    [after(4, "approval.cancelled", { type: "system" }, { stoppedBy: STRANGER })],
    "Not needed",
    "outline",
    "Not needed: Unknown person stopped Atlas.",
  ],
])("a request %s shows it, without an action", async (_, settled, label, look, status) => {
  const { card } = setup(ANA, { events: [...BASE, ...settled] });

  const shown = await card();

  expect(within(shown).getByText(label).closest("[data-look]")).toHaveAttribute("data-look", look);
  expect(within(shown).getByRole("status")).toHaveTextContent(status);
  expect(within(shown).queryByText(/acts with/)).toBeNull();
  expect(within(shown).queryAllByRole("button")).toEqual([]);
});

// fails if: another member can connect or dismiss someone else's request, or does not see what the run waits for
it("another member sees the run wait for the account, without an action", async () => {
  const { card } = setup(BRUNO);

  const shown = await card();

  expect(
    within(shown).getByText("GitHub acts with Ana Souza's own account. Waiting for them to connect it."),
  ).toBeVisible();
  expect(within(shown).queryAllByRole("button")).toEqual([]);
});

// fails if: a request of someone no longer in the Room names nobody, or offers them an action
it("a request of someone no longer in the Room says Unknown person", async () => {
  const { card } = setup(BRUNO, {
    events: [mention(1), requestOf(2, RUN, APPROVAL, { requestedBy: STRANGER, accountOwner: STRANGER })],
  });

  const shown = await card();

  expect(within(shown).getByText("Asked by Unknown person at 2:02 PM")).toBeVisible();
  expect(within(shown).queryAllByRole("button")).toEqual([]);
});

const OTHER_RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const OTHER_APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f3";
const QUEUED_RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";

/** What the working line says of each run, and whether a queued message says Queued under its bubble. */
const says = async () => {
  await screen.findAllByTestId("message-text");
  return {
    line: Array.from(
      screen.queryByRole("status", { name: "Agents working" })?.querySelectorAll("[data-run]") ?? [],
    ).map((row) => row.querySelector("[data-run-text]")?.textContent),
    queued: screen.queryAllByText("Queued", { exact: true }).length,
  };
};

// fails if: a run's line says it waits for an account when its own last request is a write, or a run that went on, or
// one without a request, reads as waiting
it("each run's line says what it waits for, from its own last request", async () => {
  setup(BRUNO, {
    events: [
      ...BASE,
      mention(4),
      requestOf(5, OTHER_RUN, OTHER_APPROVAL, {
        operation: "create_issue",
        accountOwner: undefined,
        needsAccount: undefined,
      }),
      stateOf(6, OTHER_RUN, 4, "awaiting_approval"),
      mention(7),
      stateOf(8, QUEUED_RUN, 7, "queued"),
    ],
  });

  await waitFor(async () =>
    expect(await says()).toEqual({ line: ["is waiting for an account", "is awaiting approval"], queued: 1 }),
  );
  expect(screen.getByRole("article", { name: "Atlas approval request" })).toBeVisible();
});

// fails if: a run that went on once its account was connected still reads as waiting for it
it("a run that went on once connected reads as working", async () => {
  setup(BRUNO, {
    events: [...BASE, after(4, "approval.approved", { type: "user", id: ANA.id }), stateOf(5, RUN, 1, "working")],
  });

  await waitFor(async () => expect(await says()).toEqual({ line: ["is working"], queued: 0 }));
});

// fails if: who asked for the run, reading the Room without being in it now, can connect or dismiss from it (#626
// review, N3)
it("who asked for the run, no longer a member, reads the request without an action", async () => {
  const { card } = setup(ANA, { members: [{ userId: BRUNO.id, name: BRUNO.name, role: "member" }] });

  const shown = await card();

  expect(
    within(shown).getByText("GitHub acts with Unknown person's own account. Waiting for them to connect it."),
  ).toBeVisible();
  expect(within(shown).queryAllByRole("button")).toEqual([]);
});

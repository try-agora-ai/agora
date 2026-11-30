import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { ApprovalRuleList } from "./approval-rule-list.tsx";
import { isUnclear, OperationRow } from "./operation-row.tsx";
import { RoomView } from "./room-view.tsx";

// Launch pack (ADR-0119): the approval card's preview, the reason of a decline, "Always allow", the line of an action a
// rule approved, the list of rules and the operation turned off.

const ANA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ana Souza",
  email: "ana@example.com",
  photoVersion: null,
};
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const RULE = "approvalrule_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f9";
const TOOL = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";
const AT = "2026-10-26T14:02:00.000Z";
const decisionPath = `POST /api/rooms/${ROOM}/approvals/${APPROVAL}/decision`;
const envelope = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: AT,
});
const requested = (extra: Record<string, unknown> = {}) => ({
  ...envelope(1),
  type: "approval.requested",
  author: { type: "agent", id: AGENT },
  payload: {
    approvalId: APPROVAL,
    runId: RUN,
    requestedBy: ANA.id,
    toolId: TOOL,
    toolName: "Linear",
    toolServer: "linear",
    operation: "create_comment",
    args: { issue_id: "ENG-12", body: "Shipping today.\nPlease review." },
    expiresAt: "2026-10-27T14:02:00.000Z",
    ...extra,
  },
});

function setup(events: unknown[], routes: Parameters<typeof fakeApiFetch>[0] = {}) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    [decisionPath]: { status: 204, body: null },
    [`/api/rooms/${ROOM}/events?after=${events.length}`]: {
      status: 200,
      body: { events: [], lastSeq: events.length },
    },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt: AT,
        members: [{ userId: ANA.id, name: ANA.name, role: "member" }],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={ANA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

// fails if: the card hides the integration, shows the operation only by its raw name, does not show a message as it
// will be sent, or loses the raw arguments
it("the card names the integration and the operation in words, shows the message as sent and keeps the raw JSON", async () => {
  setup([requested()]);
  const card = await screen.findByRole("article", { name: "Atlas approval request" });

  expect(within(card).getByText("Create comment")).toBeVisible();
  expect(within(card).getByText("create_comment")).toBeVisible();
  expect(card.querySelector('img[src="/assets/providers/linear.svg"]')).not.toBeNull();
  const body = within(card).getByRole("figure", { name: "Body as it will be sent" });
  expect(body.querySelector("blockquote")?.textContent).toBe("Shipping today.\nPlease review.");
  expect(
    within(card)
      .getAllByRole("term")
      .map((term) => term.textContent),
  ).toEqual(["Issue id"]);
  expect(card.querySelector("pre")?.textContent).toBe(
    JSON.stringify({ issue_id: "ENG-12", body: "Shipping today.\nPlease review." }, null, 2),
  );
});

// fails if: the reason typed is not sent with the decline, or Decline sends before asking
it("Decline asks why, and sends the reason with the decline", async () => {
  const api = setup([requested()]);
  fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
  expect(api.bodies).toEqual([]);

  fireEvent.change(screen.getByLabelText(/Why\? \(optional\)/), { target: { value: "Wrong issue" } });
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toEqual({ decision: "decline", reason: "Wrong issue", eventId: expect.any(String) });
});

// fails if: "Always allow" does not approve with the scope chosen
it.each([
  ["In this Room", "room"],
  ["In every Room", "everywhere"],
])("Always allow, %s, approves and makes a rule for %s", async (button, scope) => {
  const api = setup([requested()]);
  fireEvent.click(await screen.findByRole("button", { name: "Always allow" }));
  fireEvent.click(screen.getByRole("button", { name: button }));

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toEqual({ decision: "approve", alwaysAllow: scope, eventId: expect.any(String) });
});

// fails if: a request a rule approved asks the Room to decide, or does not say whose rule let it run
it("a request a rule approved is a compact line naming who made the rule, with nothing to decide", async () => {
  setup([requested({ rule: { ruleId: RULE, createdBy: ANA.id } })]);
  const line = await screen.findByRole("article", { name: "Atlas action approved by rule" });

  expect(within(line).getByRole("status")).toHaveTextContent(
    "Atlas used Linear · Create comment — Auto-approved by rule from Ana Souza · waiting to run",
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: a write the agent's level ran asks the Room to decide, or names nobody when the Owner is not in the Room
it("a write the agent's Read and write ran is a compact line, naming an Owner who is not in the Room (ADR-0168)", async () => {
  setup([requested({ byLevel: { grantedBy: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3ff" } })]);
  const line = await screen.findByRole("article", { name: "Atlas action run without approval" });

  expect(line).toHaveTextContent(
    "Atlas used Linear · Create comment — Ran without approval · Read and write, set by an Owner · waiting to run",
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: the decided card loses who decided, the reason of a decline, or that the approval made a rule
it.each([
  [
    { type: "approval.declined", payload: { approvalId: APPROVAL, runId: RUN, reason: "Wrong issue" } },
    /Declined by Ana Souza/,
    "Reason: Wrong issue",
  ],
  [
    { type: "approval.approved", payload: { approvalId: APPROVAL, runId: RUN, rule: { ruleId: RULE, scope: "room" } } },
    /Approved by Ana Souza at .* · always allowed in this Room · waiting to run/,
    null,
  ],
])("a decided card keeps who decided and what they said (%#)", async (decision, status, reason) => {
  setup([requested(), { ...envelope(2), author: { type: "user", id: ANA.id }, ...decision }]);
  const card = await screen.findByRole("article", { name: "Atlas approval request" });

  expect(within(card).getByRole("status").textContent).toMatch(status);
  if (reason !== null) expect(card).toHaveTextContent(reason);
  expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
});

// fails if: the list does not show what a rule allows and where, or Revoke does not remove it
it("the list of always allowed actions shows each rule and revokes it", async () => {
  const api = fakeApiFetch({
    [`/api/approval-rules?agentId=${AGENT}`]: {
      status: 200,
      body: {
        rules: [
          {
            id: RULE,
            agent: { id: AGENT, name: "Atlas" },
            tool: { id: TOOL, name: "Linear" },
            operation: "create_comment",
            room: { id: ROOM, name: "launch-plan" },
            createdBy: { id: ANA.id, name: "Ana Souza" },
            createdAt: AT,
            canRevoke: true,
          },
        ],
      },
    },
    [`DELETE /api/approval-rules/${RULE}`]: { status: 204, body: null },
  });
  vi.stubEnv("TZ", "UTC");
  render(
    <ApprovalRuleList
      client={createApiClient({ fetch: api.fetch })}
      agentId={AGENT}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
    />,
  );

  const row = await screen.findByRole("listitem", { name: "Linear create_comment" });
  expect(row).toHaveTextContent("Linear · Create comment");
  expect(row).toHaveTextContent("In launch-plan · by Ana Souza on");
  fireEvent.click(within(row).getByRole("button", { name: "Revoke" }));

  expect(await screen.findByText("No action is always allowed.")).toBeVisible();
  expect(api.requests).toContain(`DELETE /api/approval-rules/${RULE}`);
});

// fails if: an operation cannot be turned off, or an unclear one is not marked
it("an operation can be turned Off, and one whose effect is unclear is marked", () => {
  const onChange = vi.fn();
  render(
    <ul>
      <OperationRow
        name="delete_issue"
        description={null}
        access="write"
        readOnlyHint={false}
        unclear
        onChange={onChange}
      />
    </ul>,
  );

  fireEvent.click(screen.getByRole("radio", { name: "Off" }));

  expect(onChange).toHaveBeenCalledWith("off");
  expect(screen.getByText("Unclear")).toBeVisible();
  expect(isUnclear({ description: null, access: "write", readOnlyHint: false })).toBe(true);
  expect(isUnclear({ description: "Lists issues", access: "write", readOnlyHint: true })).toBe(true);
  expect(isUnclear({ description: "Lists issues", access: "read", readOnlyHint: true })).toBe(false);
});

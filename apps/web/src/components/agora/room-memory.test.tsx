import type { MemoryItem, RoomEvent } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #988 (ADR-0110): "Mark as decision" on a message and the Room memory panel.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", email: "bea@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const FIRST = "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";
const OLDER = "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a0";
const MEMORY = `/api/rooms/${ROOM_ID}/memory`;
const LAUNCH = "We launch the beta on 10 January";

const ROOM = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
};
const message: RoomEvent = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "message.posted",
  author: { type: "user", id: BEA.id },
  payload: { text: `  ${LAUNCH}  ` },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const confirmed: RoomEvent = {
  seq: 2,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
  type: "memory.confirmed",
  author: { type: "user", id: ADA.id },
  payload: { memoryId: FIRST, kind: "decision", sourceSeqs: [1] },
  createdAt: "2026-10-02T10:01:00.000Z",
};
const item = (overrides: Partial<MemoryItem> = {}): MemoryItem => ({
  memoryId: FIRST,
  kind: "decision",
  status: "active",
  statement: LAUNCH,
  rationale: null,
  sourceSeqs: [1],
  assigneeUserId: null,
  dueAt: null,
  validFrom: "2026-10-02T10:01:00.000Z",
  validTo: null,
  recordedAt: "2026-10-02T10:01:00.000Z",
  supersededAt: null,
  supersedesId: null,
  confirmedBy: ADA.id,
  retractedBy: null,
  retractedAt: null,
  erased: false,
  canErase: false,
  ...overrides,
});
const memoryOf = (
  items: MemoryItem[],
  flags: Partial<{ enabled: boolean; canChange: boolean; canManage: boolean }> = {},
) => ({
  status: 200,
  body: { enabled: true, canChange: true, canManage: false, items, forgotten: [], ...flags },
});

function renderRoom(
  routes: Parameters<typeof fakeApiFetch>[0],
  {
    user = BEA,
    canMarkMemory = true,
    events = [message],
  }: { user?: typeof ADA; canMarkMemory?: boolean; events?: RoomEvent[] } = {},
) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    [`/api/rooms/${ROOM_ID}/reactions?seqs=1`]: { status: 200, body: { lastSeq: events.length, reactions: [] } },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{ ...roomAs(ROOM, user.id), canMarkMemory }}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

const markedEvent = { status: 201, body: confirmed };

// fails if: the form is not filled with the message, or the mark is not sent with its kind and its source
it("Mark as decision opens a form filled with the message and saves the decision", async () => {
  const api = renderRoom({ [`POST ${MEMORY}`]: markedEvent });

  fireEvent.click(await screen.findByRole("button", { name: "Mark as decision" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark as decision" });
  expect(within(dialog).getByLabelText("What to remember")).toHaveProperty("value", LAUNCH);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save decision" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies).toEqual([{ eventId: expect.any(String), kind: "decision", statement: LAUNCH, sourceSeq: 1 }]);
});

// fails if: a commitment loses who took it on or its deadline
it("a commitment is saved with who takes it on and by when", async () => {
  const api = renderRoom({ [`POST ${MEMORY}`]: markedEvent });

  fireEvent.click(await screen.findByRole("button", { name: "Mark as decision" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark as decision" });
  fireEvent.change(within(dialog).getByLabelText("Kind"), { target: { value: "commitment" } });
  fireEvent.change(within(dialog).getByLabelText("Assigned to"), { target: { value: ADA.id } });
  fireEvent.change(within(dialog).getByLabelText("Due"), { target: { value: "2027-01-10" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save commitment" }));

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toMatchObject({
    kind: "commitment",
    assigneeUserId: ADA.id,
    dueAt: expect.stringMatching(/^2027-01-1/),
  });
});

// fails if: an item alike is saved as a second one without asking, or "Replace it" does not replace it
it("an item alike is offered as Replace it, which sends the replacement", async () => {
  const api = renderRoom({
    [`POST ${MEMORY}`]: [
      {
        status: 409,
        body: {
          type: "about:blank",
          title: "Something similar is in memory",
          status: 409,
          code: "possible_duplicate",
          similar: [{ memoryId: OLDER, statement: "We launch the beta on 3 January" }],
        },
      },
      markedEvent,
    ],
  });

  fireEvent.click(await screen.findByRole("button", { name: "Mark as decision" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark as decision" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save decision" }));
  expect(await within(dialog).findByText("“We launch the beta on 3 January”")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace it" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies[1]).toMatchObject({ statement: LAUNCH, supersedesId: OLDER });
});

// fails if: a refusal closes the form or loses what was typed
it("a refusal keeps the form open with the reason", async () => {
  renderRoom({
    [`POST ${MEMORY}`]: {
      status: 422,
      body: {
        type: "about:blank",
        title: "Sensitive data",
        status: 422,
        code: "sensitive",
        detail: "Memory never keeps document numbers, cards, keys or passwords.",
      },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Mark as decision" }));
  const dialog = await screen.findByRole("dialog", { name: "Mark as decision" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save decision" }));

  expect(
    await within(dialog).findByText("Memory never keeps document numbers, cards, keys or passwords."),
  ).toBeTruthy();
  expect(within(dialog).getByLabelText("What to remember")).toHaveProperty("value", LAUNCH);
});

// fails if: someone who may not add to Room memory is offered "Mark as decision"
it("without the permission to mark, no message offers Mark as decision", async () => {
  renderRoom({}, { canMarkMemory: false });

  expect(await screen.findByText(LAUNCH)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mark as decision" })).toBeNull();
});

// fails if: the panel leaves out an item's section, who confirmed it or its History
it("Room memory lists the items by kind, with who confirmed them and their History", async () => {
  renderRoom({
    [MEMORY]: memoryOf([
      item(),
      item({
        memoryId: OLDER,
        kind: "commitment",
        statement: "Bea sends the launch checklist",
        assigneeUserId: BEA.id,
        dueAt: "2026-10-05T23:59:59.000Z",
      }),
    ]),
    [`${MEMORY}/${FIRST}/history`]: {
      status: 200,
      body: {
        items: [
          item({ supersedesId: OLDER }),
          item({ memoryId: OLDER, status: "superseded", statement: "We launch the beta on 3 January" }),
        ],
      },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  const decisions = await within(panel).findByRole("region", { name: "Decisions" });
  expect(within(decisions).getByText(LAUNCH)).toBeTruthy();
  expect(within(decisions).getByText(/Confirmed by Ada Lovelace/)).toBeTruthy();
  const owners = within(panel).getByRole("region", { name: "Owners & deadlines" });
  expect(within(owners).getByText("Assigned to Bea Souza")).toBeTruthy();
  expect(within(owners).getByText("Still true?")).toBeTruthy();

  fireEvent.click(within(decisions).getByRole("button", { name: "History" }));
  const history = await within(decisions).findByRole("list", { name: "History" });
  expect(within(history).getByText("We launch the beta on 3 January")).toBeTruthy();
  expect(within(history).getByText(/Replaced/)).toBeTruthy();
});

// fails if: Forget is not sent, or the panel keeps showing the forgotten item
it("Forget sends the change and reads the panel again", async () => {
  const api = renderRoom({
    [MEMORY]: [memoryOf([item()]), memoryOf([])],
    [`POST ${MEMORY}/${FIRST}/forget`]: {
      status: 201,
      body: { ...confirmed, seq: 3, type: "memory.retracted", payload: { memoryId: FIRST, kind: "decision" } },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Forget" }));

  expect(await within(panel).findByText(/Nothing here yet/)).toBeTruthy();
  expect(api.requests).toContain(`POST ${MEMORY}/${FIRST}/forget`);
  expect(within(panel).queryByRole("button", { name: "Delete permanently" })).toBeNull();
});

// fails if: Delete permanently goes without a confirmation, or is not sent once confirmed
it("Delete permanently asks first, then sends it", async () => {
  const api = renderRoom(
    {
      [MEMORY]: [memoryOf([item({ canErase: true })]), memoryOf([])],
      [`POST ${MEMORY}/${FIRST}/erase`]: {
        status: 201,
        body: { ...confirmed, seq: 3, type: "memory.erased", payload: { memoryId: FIRST, kind: "decision" } },
      },
    },
    { user: ADA },
  );

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Delete permanently" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Delete this decision permanently?" });
  expect(api.requests).not.toContain(`POST ${MEMORY}/${FIRST}/erase`);
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete permanently" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.requests).toContain(`POST ${MEMORY}/${FIRST}/erase`);
});

// fails if: an admin cannot turn the memory off, or a Room with memory off still offers to change it
it("an admin turns the memory off: the items stay, read-only, and messages stop offering Mark as decision", async () => {
  const api = renderRoom(
    {
      [MEMORY]: [
        memoryOf([item()], { canManage: true }),
        memoryOf([item()], { enabled: false, canChange: false, canManage: true }),
      ],
      [`PUT ${MEMORY}/settings`]: { status: 200, body: { enabled: false } },
    },
    { user: ADA },
  );

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  expect(await screen.findByRole("button", { name: "Mark as decision" })).toBeTruthy();
  fireEvent.click(await within(panel).findByRole("button", { name: "Turn memory off" }));

  expect(await within(panel).findByText(/Memory is off/)).toBeTruthy();
  expect(api.bodies).toEqual([{ enabled: false }]);
  expect(within(panel).getByText(LAUNCH)).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Forget" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Mark as decision" })).toBeNull();
});

// fails if: a memory event shows its text, or shows no line at all
it("the conversation shows a discreet line for a decision marked, without its text", async () => {
  renderRoom({}, { events: [message, confirmed] });

  expect(await screen.findByText("Ada Lovelace marked a decision for Room memory")).toBeTruthy();
  expect(screen.getAllByText(new RegExp(LAUNCH))).toHaveLength(1);
});

// fails if: an item forgotten by someone else can no longer be deleted permanently by who confirmed it
it("who may delete a forgotten item permanently finds it under Forgotten and deletes it", async () => {
  const forgotten = item({
    status: "retracted",
    retractedBy: BEA.id,
    retractedAt: "2026-10-03T10:00:00.000Z",
    canErase: true,
  });
  const api = renderRoom(
    {
      [MEMORY]: [
        { status: 200, body: { enabled: true, canChange: true, canManage: true, items: [], forgotten: [forgotten] } },
        memoryOf([]),
      ],
      [`POST ${MEMORY}/${FIRST}/erase`]: {
        status: 201,
        body: { ...confirmed, seq: 3, type: "memory.erased", payload: { memoryId: FIRST, kind: "decision" } },
      },
    },
    { user: ADA },
  );

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  const section = await within(panel).findByRole("region", { name: "Forgotten" });
  expect(within(section).getByText(LAUNCH)).toBeTruthy();
  expect(within(section).getByText(/Forgotten by Bea Souza/)).toBeTruthy();
  expect(within(section).queryByRole("button", { name: "Forget" })).toBeNull();
  fireEvent.click(within(section).getByRole("button", { name: "Delete permanently" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Delete this decision permanently?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete permanently" }));

  await waitFor(() => expect(within(panel).queryByRole("region", { name: "Forgotten" })).toBeNull());
  expect(api.requests).toContain(`POST ${MEMORY}/${FIRST}/erase`);
});

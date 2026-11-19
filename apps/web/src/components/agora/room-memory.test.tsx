import type { MemoryItem, RoomEvent } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #988 (ADR-0110): "Mark as decision" on a message and the Room memory panel.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea Souza",
  email: "bea@example.com",
  photoVersion: null,
};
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

// fails if: the Room still asks people to maintain memory by marking messages
it("a Room never offers a manual marking or confirmation flow, even with legacy permission", async () => {
  renderRoom({}, { canMarkMemory: true });
  expect(await screen.findByText(LAUNCH)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mark as decision" })).toBeNull();
  expect(screen.queryByText("Remember this?")).toBeNull();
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
  expect(within(owners).queryByText("Still true?")).toBeNull();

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
  fireEvent.pointerDown(await within(panel).findByRole("button", { name: "More memory actions" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Forget" }));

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
  fireEvent.pointerDown(await within(panel).findByRole("button", { name: "More memory actions" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete permanently" }));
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
  expect(screen.queryByRole("button", { name: "Mark as decision" })).toBeNull();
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
  fireEvent.pointerDown(within(section).getByRole("button", { name: "More memory actions" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete permanently" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Delete this decision permanently?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete permanently" }));

  await waitFor(() => expect(within(panel).queryByRole("region", { name: "Forgotten" })).toBeNull());
  expect(api.requests).toContain(`POST ${MEMORY}/${FIRST}/erase`);
});

// fails if: the panel hides primary evidence, conflict or coverage, or presents system admission as human confirmation
it("a system item shows evidence, conflict and unpublished coverage with no confirmation CTA", async () => {
  renderRoom({
    [MEMORY]: memoryOf([
      item({
        status: "conflicted",
        confirmedBy: null,
        admission: {
          extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
          verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
          verdict: "supported",
          validatedAt: "2026-10-02T10:01:00.000Z",
          evidence: [
            {
              seq: 1,
              start: 2,
              end: 34,
              quote: LAUNCH,
              author: { type: "user", id: BEA.id },
              assertedAt: message.createdAt,
            },
          ],
        },
      }),
    ]),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  expect(await within(panel).findByText("In dispute")).toBeTruthy();
  expect(within(panel).getByText("Conversation coverage has not been published yet.")).toBeTruthy();
  expect(within(panel).getByText("Recorded automatically")).toBeTruthy();
  expect(within(panel).queryByText(/Confirmed by/)).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Sources" }));
  expect(await within(panel).findByText(`“${LAUNCH}”`)).toBeTruthy();
  expect(within(panel).getByText(/Bea Souza.*Message #1/)).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Keep both" })).toBeNull();
});

// fails if: a former human confirmer loses the existing right to erase their version after system admission replaces it
it.each(["current", "forgotten"])(
  "History preserves a legacy confirmer's right to erase a %s mixed chain",
  async (state) => {
    const api = renderRoom({
      [MEMORY]: [
        state === "current"
          ? memoryOf([item({ confirmedBy: null, supersedesId: OLDER })])
          : {
              ...memoryOf([]),
              body: {
                ...memoryOf([]).body,
                forgotten: [
                  item({
                    status: "retracted",
                    confirmedBy: null,
                    supersedesId: OLDER,
                    retractedBy: ADA.id,
                    retractedAt: "2026-10-03T10:00:00.000Z",
                  }),
                ],
              },
            },
        memoryOf([]),
      ],
      [`${MEMORY}/${FIRST}/history`]: {
        status: 200,
        body: {
          items: [
            item({ confirmedBy: null, supersedesId: OLDER }),
            item({ memoryId: OLDER, status: "superseded", canErase: true }),
          ],
        },
      },
      [`POST ${MEMORY}/${OLDER}/erase`]: {
        status: 201,
        body: { ...confirmed, seq: 3, type: "memory.erased", payload: { memoryId: OLDER, kind: "decision" } },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
    const panel = await screen.findByRole("complementary", { name: "Room memory" });
    fireEvent.click(await within(panel).findByRole("button", { name: "History" }));
    const history = await within(panel).findByRole("list", { name: "History" });
    expect(within(history).queryByRole("button", { name: "Delete permanently" })).toBeNull();
    fireEvent.pointerDown(within(panel).getByRole("button", { name: "More memory actions" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete permanently" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Delete this decision permanently?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(api.requests).toContain(`POST ${MEMORY}/${OLDER}/erase`));
  },
);

// fails if: automatic maintenance fills the conversation with routine admission notices
it.each(["decision", "commitment", "fact", "open_question"] as const)(
  "automatic %s admissions stay in the log without a conversation line",
  async (kind) => {
    renderRoom(
      {},
      {
        events: [
          message,
          {
            ...confirmed,
            type: "memory.admitted",
            author: { type: "system" },
            payload: { memoryId: FIRST, kind, sourceSeqs: [1] },
          },
        ],
      },
    );
    expect(await screen.findByText(LAUNCH)).toBeTruthy();
    expect(screen.queryByText(/Room memory recorded/)).toBeNull();
  },
);

// fails if: a secondary destructive action is shown next to the ordinary source and contest controls
it("secondary lifecycle actions stay inside the item menu", async () => {
  renderRoom({ [MEMORY]: memoryOf([item({ canErase: true })]) });
  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  expect(await within(panel).findByText(LAUNCH)).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Forget" })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Delete permanently" })).toBeNull();
  expect(within(panel).getByRole("button", { name: "This is wrong" })).toBeTruthy();
});

// fails if: a hidden automatic admission still breaks the visual grouping of two messages by the same person
it("automatic admission does not separate consecutive human messages", async () => {
  renderRoom(
    {
      [`/api/rooms/${ROOM_ID}/reactions?seqs=1%2C3`]: { status: 200, body: { lastSeq: 3, reactions: [] } },
    },
    {
      events: [
        message,
        { ...confirmed, type: "memory.admitted", author: { type: "system" } },
        {
          ...message,
          seq: 3,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000003",
          payload: { text: "Here is the next part of the plan" },
          createdAt: "2026-10-02T10:01:00.000Z",
        },
      ],
    },
  );
  const second = await screen.findByText("Here is the next part of the plan");
  expect(second.closest("article")).toHaveAttribute("data-continuation", "true");
});

// fails if: a history loaded before shutdown keeps offering erasure after the server makes memory read-only
it("turning memory off invalidates the History permissions already loaded", async () => {
  renderRoom(
    {
      [MEMORY]: [
        memoryOf([item({ canErase: true })], { canManage: true }),
        memoryOf([item({ canErase: false })], { enabled: false, canChange: false, canManage: true }),
      ],
      [`${MEMORY}/${FIRST}/history`]: { status: 200, body: { items: [item({ canErase: true })] } },
      [`PUT ${MEMORY}/settings`]: { status: 200, body: { enabled: false } },
    },
    { user: ADA },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  fireEvent.click(await within(panel).findByRole("button", { name: "History" }));
  await within(panel).findByRole("list", { name: "History" });
  fireEvent.click(within(panel).getByRole("button", { name: "Turn memory off" }));
  await within(panel).findByText(/Memory is off/);
  expect(within(panel).queryByRole("button", { name: "More memory actions" })).toBeNull();
});

// fails if: newly logged automatic conflicts add timeline noise or split a human message group
it("automatic conflict events stay silent in the conversation", async () => {
  renderRoom(
    { [`/api/rooms/${ROOM_ID}/reactions?seqs=1%2C3`]: { status: 200, body: { lastSeq: 3, reactions: [] } } },
    {
      events: [
        message,
        {
          seq: 2,
          eventId: confirmed.eventId,
          type: "memory.conflicted",
          author: { type: "system" },
          payload: { memoryId: FIRST, kind: "decision" },
          createdAt: confirmed.createdAt,
        },
        {
          ...message,
          seq: 3,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000003",
          payload: { text: "The conversation continues after the maintenance event" },
          createdAt: confirmed.createdAt,
        },
      ],
    },
  );
  const next = await screen.findByText("The conversation continues after the maintenance event");
  expect(screen.queryByText("Room memory has an unresolved conflict")).toBeNull();
  expect(next.closest("article")).toHaveAttribute("data-continuation", "true");
});

// fails if: the existing panel hides continuity or the uncovered tail while showing durable memory
it("shows continuity and pending coverage in the existing Room memory panel", async () => {
  const response = memoryOf([]);
  renderRoom({
    [MEMORY]: {
      ...response,
      body: {
        ...response.body,
        coverage: { latestEvidenceSeq: null, processedThroughSeq: 42 },
        continuity: { summary: "Goal: resume launch planning.", pending: true },
      },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  expect(await within(panel).findByText("Goal: resume launch planning.")).toBeTruthy();
  expect(within(panel).getByText("Covers through message #42.")).toBeTruthy();
  expect(within(panel).getByText("New messages are waiting for the next update.")).toBeTruthy();
});

// fails if: "No longer valid" forgets without its reason, or the panel does not offer to edit an active item
it("No longer valid ends the item with its reason, and Edit is offered on an active item", async () => {
  const api = renderRoom({
    [MEMORY]: [memoryOf([item()]), memoryOf([])],
    [`POST ${MEMORY}/${FIRST}/forget`]: {
      status: 201,
      body: { ...confirmed, seq: 3, type: "memory.retracted", payload: { memoryId: FIRST, kind: "decision" } },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Room memory" }));
  const panel = await screen.findByRole("complementary", { name: "Room memory" });
  expect(await within(panel).findByRole("button", { name: "Edit" })).toBeTruthy();
  expect(within(panel).getByText(/^Confirmed by Ada Lovelace · Valid since /)).toBeTruthy();
  fireEvent.pointerDown(within(panel).getByRole("button", { name: "More memory actions" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "No longer valid" }));

  expect(await within(panel).findByText(/Nothing here yet/)).toBeTruthy();
  expect(api.bodies).toContainEqual({ eventId: expect.any(String), reason: "outdated" });
});

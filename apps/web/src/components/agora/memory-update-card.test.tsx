import type { MemoryItem } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { MemoryUpdateCard } from "./memory-update-card.tsx";

const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ITEM = "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const MEMORY = `/api/rooms/${ROOM_ID}/memory`;
const HISTORY = `${MEMORY}/${ITEM}/history`;
const LAUNCH = "We launch the beta on 10 January";
const EVENT = {
  seq: 9,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000009",
  type: "memory.retracted",
  author: { type: "user", id: BEA },
  payload: { memoryId: ITEM, kind: "decision" },
  createdAt: "2026-10-02T10:05:00.000Z",
};

const item = (overrides: Partial<MemoryItem> = {}): MemoryItem => ({
  memoryId: ITEM,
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
  confirmedBy: null,
  retractedBy: null,
  retractedAt: null,
  erased: false,
  canErase: false,
  ...overrides,
});

function renderCard(routes: Parameters<typeof fakeApiFetch>[0], canChange = true) {
  const api = fakeApiFetch(routes);
  render(
    <MemoryUpdateCard
      client={createApiClient({ fetch: api.fetch })}
      roomId={ROOM_ID}
      memoryId={ITEM}
      canChange={canChange}
      nameOf={() => "Bea Souza"}
      onSignedOut={() => undefined}
    />,
  );
  return api;
}

// fails if: the card does not show the item it announces, or Undo deletes instead of invalidating with a reason
it("the card shows the admitted item, and Undo invalidates it with the reason undo", async () => {
  const api = renderCard({
    [HISTORY]: [
      { status: 200, body: { items: [item()] } },
      {
        status: 200,
        body: {
          items: [
            item({
              status: "retracted",
              retractedBy: BEA,
              retractedAt: "2026-10-02T10:05:00.000Z",
              retractedReason: "undo",
            }),
          ],
        },
      },
    ],
    [`POST ${MEMORY}/${ITEM}/forget`]: { status: 201, body: EVENT },
  });

  expect(await screen.findByText(LAUNCH)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));

  expect(await screen.findByText("Undone by Bea Souza")).toBeTruthy();
  expect(api.bodies).toEqual([{ eventId: expect.any(String), reason: "undo" }]);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

// fails if: Edit does not write a new version replacing the item, from the same source message
it("Edit writes a new version that replaces the item", async () => {
  const api = renderCard({
    [HISTORY]: [
      { status: 200, body: { items: [item()] } },
      {
        status: 200,
        body: {
          items: [
            item({ memoryId: "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a2", statement: "We launch on 3 March" }),
            item({ status: "superseded", supersededAt: "2026-10-02T10:06:00.000Z" }),
          ],
        },
      },
    ],
    [`POST ${MEMORY}`]: {
      status: 201,
      body: { ...EVENT, type: "memory.confirmed", payload: { memoryId: ITEM, kind: "decision", sourceSeqs: [1] } },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Memory item" }), { target: { value: "We launch on 3 March" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Edited since: We launch on 3 March")).toBeTruthy();
  expect(api.bodies).toEqual([
    {
      eventId: expect.any(String),
      kind: "decision",
      statement: "We launch on 3 March",
      sourceSeq: 1,
      supersedesId: ITEM,
    },
  ]);
});

// fails if: a reader of the Room is offered Undo or Edit
it("a reader sees the card without Undo or Edit", async () => {
  renderCard({ [HISTORY]: { status: 200, body: { items: [item()] } } }, false);

  expect(await screen.findByText(LAUNCH)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

// fails if: an item the reader may no longer see, or deleted permanently, shows its text or its actions
it("an item no longer available says so, without actions", async () => {
  renderCard({
    [HISTORY]: { status: 404, body: { type: "about:blank", code: "not_found", title: "Not found", status: 404 } },
  });

  expect(await screen.findByText("Memory updated · no longer available")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
});

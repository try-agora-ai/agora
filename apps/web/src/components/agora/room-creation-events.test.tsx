import type { RoomEvent } from "@agora/contracts";
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { membersAfter } from "@/lib/room-members.ts";
import { NO_ROOMS, ROOM_A, renderApp, roomDetail, SIGNED_IN, USER } from "@/testing/render-app.tsx";
import { SystemLine } from "./system-line.tsx";

const id = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const proposalId = `proposal_${id}`;
const base = { eventId: id, createdAt: "2026-10-02T10:00:00.000Z" };
const creations = [
  {
    ...base,
    seq: 2,
    type: "creation.proposed",
    author: { type: "agent", id: `agent_${id}` },
    payload: {
      proposalId,
      proposal: {
        kind: "skill",
        name: "Private proposal",
        description: "Hidden configuration",
        whenToUse: "When asked",
        instructions: "Keep it private",
        tools: [],
      },
    },
  },
  {
    ...base,
    seq: 3,
    type: "creation.completed",
    author: { type: "system" },
    payload: { proposalId, decidedBy: USER.id, item: { kind: "skill", id: `skill_${id}`, name: "Private proposal" } },
  },
  {
    ...base,
    seq: 4,
    type: "creation.declined",
    author: { type: "system" },
    payload: { proposalId, decidedBy: USER.id },
  },
] satisfies RoomEvent[];
const message = (seq: number, text: string, createdAt: string): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text },
  createdAt,
});

it("creation events leave the Room's messages visible without a proposal line or a date of their own", async () => {
  const events = [
    message(1, "Before the proposal", "2026-10-01T10:00:00.000Z"),
    ...creations,
    message(5, "After the proposal", "2026-10-03T10:00:00.000Z"),
  ];
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events, lastSeq: 5 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByText("Before the proposal")).toBeVisible();
  expect(await screen.findByText("After the proposal")).toBeVisible();
  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(within(conversation).getAllByRole("article")).toHaveLength(2);
  expect(within(conversation).queryAllByRole("note")).toHaveLength(0);
  expect(within(conversation).getAllByRole("separator")).toHaveLength(2);
  expect(conversation).not.toHaveTextContent("Private proposal");
  expect(conversation).not.toHaveTextContent("Hidden configuration");
  expect(screen.queryByRole("region", { name: "Skill proposal" })).toBeNull();
});

it.each(creations)("$type is represented by its proposal card rather than a system line", (event) => {
  const { container } = render(<SystemLine event={event} authorName="Ada" nameOfAgent={() => "Metis"} />);
  expect(container).toBeEmptyDOMElement();
});

it.each(creations)("$type changes no Room member", (event) => {
  const opened = [
    { userId: USER.id, name: USER.name, photoVersion: null, role: "admin" as const, status: "active" as const },
  ];
  expect(membersAfter(opened, [event])).toEqual(opened);
});

// fails if: recognizing creation decisions makes an existing cancellation look like a new member
it("an approval cancellation still changes no Room member", () => {
  const opened = [
    { userId: USER.id, name: USER.name, photoVersion: null, role: "admin" as const, status: "active" as const },
  ];
  expect(
    membersAfter(opened, [
      {
        ...base,
        seq: 5,
        type: "approval.cancelled",
        author: { type: "system" },
        payload: { approvalId: `approval_${id}`, runId: `run_${id}`, stoppedBy: USER.id },
      },
    ]),
  ).toEqual(opened);
});

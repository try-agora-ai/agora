import type { RoomCallListing, RoomCallResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { RoomMeetingsPanel } from "./room-meetings-panel.tsx";

// #1043: Meetings, the Room's calls with each one's summary and transcript.

const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const CALL_1 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const CALL_2 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const NOW = new Date("2026-11-10T18:00:00.000Z");
const CALLS = `/api/rooms/${ROOM_ID}/calls`;

const listing = (overrides: Partial<RoomCallListing> = {}): RoomCallListing => ({
  callId: CALL_1,
  state: "ended",
  platform: "google_meet",
  title: "Google Meet call",
  startedAt: "2026-11-10T14:00:00.000Z",
  endedAt: "2026-11-10T14:25:00.000Z",
  scheduledFor: null,
  agents: [{ agentId: AGENT, name: "Atlas" }],
  lines: 3,
  hasSummary: true,
  ...overrides,
});
const line = (seq: number, name: string, text: string) => ({
  seq,
  speaker: { name },
  text,
  createdAt: "2026-11-10T14:01:00.000Z",
});
const page = (overrides: Partial<RoomCallResponse> = {}): RoomCallResponse => ({
  ...listing(),
  transcript: [
    line(4, "Ada", "What is the deadline?"),
    line(5, "Grace", "Friday, for the beta."),
    line(6, "Ada", "And the budget?"),
  ],
  summary: { seq: 9, agentId: AGENT, text: "**Decisions**\n\n- Ship the beta on Friday" },
  notes: null,
  ...overrides,
});

function renderPanel(routes: Parameters<typeof fakeApiFetch>[0], callId: string | null = null) {
  const api = fakeApiFetch(routes);
  const client = createApiClient({ fetch: api.fetch });
  function Panel() {
    const [open, setOpen] = useState(callId);
    return (
      <RoomMeetingsPanel
        client={client}
        roomId={ROOM_ID}
        events={[]}
        callId={open}
        onOpenCall={setOpen}
        onClose={() => undefined}
        onSignedOut={() => undefined}
        now={NOW}
      />
    );
  }
  render(<Panel />);
  return api;
}

const meetingRows = () =>
  within(screen.getByRole("list", { name: "Meetings of the Room" }))
    .getAllByRole("button")
    .map((row) => row.textContent);

// fails if: a call loses its state, its length, its lines or its agents in the list
it("lists the Room's meetings with when, how long, how many lines and which agents, live and scheduled marked", async () => {
  renderPanel({
    [CALLS]: {
      status: 200,
      body: {
        calls: [
          listing({
            callId: CALL_2,
            state: "scheduled",
            startedAt: "2026-11-10T17:00:00.000Z",
            scheduledFor: "2026-11-10T20:00:00.000Z",
            endedAt: null,
            lines: 0,
            hasSummary: false,
          }),
          listing(),
        ],
      },
    },
  });

  await screen.findByRole("list", { name: "Meetings of the Room" });
  const rows = meetingRows();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("Scheduled");
  expect(rows[0]).toContain("0 lines · Atlas");
  expect(rows[1]).not.toContain("Live");
  expect(rows[1]).toContain("25 min · 3 lines · Atlas");
});

// fails if: opening a meeting does not show its summary before the transcript, or Back loses the list
it("opens a meeting at its summary, rendered as Markdown, then its whole transcript, and goes back to the list", async () => {
  const api = renderPanel({
    [CALLS]: [
      { status: 200, body: { calls: [listing()] } },
      { status: 200, body: { calls: [listing()] } },
    ],
    [`${CALLS}/${CALL_1}`]: { status: 200, body: page() },
  });

  fireEvent.click(await screen.findByRole("button", { name: /Google Meet call/ }));

  // Before the notes are written, the Summary tab shows the agent's summary from the Room.
  const summary = await screen.findByRole("tabpanel", { name: "Summary" });
  expect(await within(summary).findByText("Decisions")).toHaveProperty("tagName", "STRONG");
  expect(within(summary).getByText("Ship the beta on Friday")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Transcript · 3" }));
  const lines = within(screen.getByRole("list", { name: "Lines" })).getAllByRole("listitem");
  expect(lines.map((item) => item.querySelector("p")?.textContent)).toEqual([
    "Ada: What is the deadline?",
    "Grace: Friday, for the beta.",
    "Ada: And the budget?",
  ]);
  expect(api.requests).toContain(`GET ${CALLS}/${CALL_1}`);

  fireEvent.click(screen.getByRole("button", { name: "All meetings" }));
  expect(await screen.findByRole("list", { name: "Meetings of the Room" })).toBeTruthy();
});

// fails if: the search does not narrow the transcript, or matches only the text and not who spoke
it("the search keeps only the lines that match, by what was said or who said it", async () => {
  renderPanel({ [`${CALLS}/${CALL_1}`]: { status: 200, body: page() } }, CALL_1);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Transcript · 3" }));
  const search = await screen.findByRole("searchbox", { name: "Search transcript" });
  const shown = () =>
    within(screen.getByRole("list", { name: "Lines" }))
      .getAllByRole("listitem")
      .map((item) => item.querySelector("p")?.textContent);

  fireEvent.change(search, { target: { value: "  BUDGET " } });
  expect(shown()).toEqual(["Ada: And the budget?"]);

  fireEvent.change(search, { target: { value: "grace" } });
  expect(shown()).toEqual(["Grace: Friday, for the beta."]);

  fireEvent.change(search, { target: { value: "launch" } });
  expect(screen.queryByRole("list", { name: "Lines" })).toBeNull();
  expect(screen.getByText("No lines match “launch”.")).toBeTruthy();
});

// fails if: a live call without a summary yet reads as broken, or the transcript keeps a search box with nothing to search
it("a live call says the summary comes at its end, and a call with no lines says so", async () => {
  renderPanel(
    {
      [`${CALLS}/${CALL_1}`]: {
        status: 200,
        body: page({ state: "active", endedAt: null, lines: 0, hasSummary: false, transcript: [], summary: null }),
      },
    },
    CALL_1,
  );

  expect(await screen.findByText("The summary is written when the call ends.")).toBeTruthy();
  expect(screen.getByText("Live")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Transcript · 0" }));
  expect(await screen.findByText("Nothing was said in this call yet.")).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
});

// fails if: a call of the Room and an external meeting's call look alike in the list or on their page (#1293)
it("tells a call of the Room from an external meeting's call by its icon, in the list and on its page", async () => {
  renderPanel({
    [CALLS]: {
      status: 200,
      body: {
        calls: [
          listing({ callId: CALL_2, platform: "livekit", title: "Room call" }),
          listing({ platform: "zoom", title: "Zoom call" }),
        ],
      },
    },
    [`${CALLS}/${CALL_2}`]: { status: 200, body: page({ callId: CALL_2, platform: "livekit", title: "Room call" }) },
  });

  await screen.findByRole("list", { name: "Meetings of the Room" });
  const rows = within(screen.getByRole("list", { name: "Meetings of the Room" })).getAllByRole("button");
  expect(rows.map((row) => row.querySelector("svg")?.dataset.platform)).toEqual(["livekit", "zoom"]);
  expect(rows[0]).toHaveTextContent(/^Room call/);
  expect(rows[1]).toHaveTextContent(/^Zoom call/);

  fireEvent.click(screen.getByRole("button", { name: /^Room call/ }));
  const heading = await screen.findByRole("heading", { name: /Room call/ });
  expect(heading.querySelector("svg")?.dataset.platform).toBe("livekit");
});

// fails if: a Room with no calls shows an empty list instead of saying what Meetings holds, or speaks of Google Meet
// only, when a call of the Room is kept here too (#1293)
it("a Room without calls says that meetings are kept here", async () => {
  renderPanel({ [CALLS]: { status: 200, body: { calls: [] } } });

  expect(await screen.findByText("No meetings yet.")).toBeTruthy();
  expect(screen.getByText("When a call of this Room ends, its summary and transcript are kept here.")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Meetings of the Room" })).toBeNull();
});

// fails if: a failed reading leaves the panel loading forever, or Try again does not read again
it("a failed reading says so and reads again on Try again", async () => {
  const api = renderPanel({
    [CALLS]: [
      { status: 503, body: {} },
      { status: 200, body: { calls: [listing()] } },
    ],
  });

  const failed = await screen.findByRole("alert");
  expect(failed).toHaveTextContent("Could not load meetings.");
  fireEvent.click(within(failed).getByRole("button"));

  expect(await screen.findByRole("list", { name: "Meetings of the Room" })).toBeTruthy();
  expect(api.requests.filter((request) => request === `GET ${CALLS}`)).toHaveLength(2);
});

// fails if: the meeting's notes (decisions, tasks with owner and deadline, open questions) are not on its Summary, or
// the transcript is not on its own tab
it("a meeting's Summary shows its notes with the tasks, and the transcript has a tab of its own", async () => {
  renderPanel(
    {
      [`GET ${CALLS}/${CALL_1}`]: {
        status: 200,
        body: page({
          notes: {
            summary: "The team agreed on the beta.",
            decisions: ["Ship the beta on Friday"],
            tasks: [{ title: "Send the deck", owner: "Grace", due: "Thursday" }],
            openQuestions: ["What is the budget?"],
          },
        }),
      },
    },
    CALL_1,
  );
  expect(await screen.findByText("The team agreed on the beta.")).toBeVisible();
  expect(screen.getByText("Ship the beta on Friday")).toBeVisible();
  expect(screen.getByText("Send the deck")).toBeVisible();
  expect(screen.getByText("Grace · Due Thursday")).toBeVisible();
  expect(screen.getByText("What is the budget?")).toBeVisible();
  expect(screen.queryByText("Friday, for the beta.")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Transcript · 3" }));
  expect(await screen.findByText("Friday, for the beta.")).toBeVisible();
});

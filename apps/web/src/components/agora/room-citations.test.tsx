import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #259: an agent's reply shows its citations (#250, D15 of epic #2): the number inline with the icon of the source,
// the passage kept in the citation on hover or keyboard focus, the origin opened in another tab, and the sources cited
// at the end of the message.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const DATA_SOURCE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const FILE_ID = "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const question = {
  seq: 1,
  eventId: eventId(1),
  type: "message.posted",
  author: { type: "user", id: ADA.id },
  payload: { text: "@Atlas what could still delay the launch review?" },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const reply = (payload: Record<string, unknown>) => ({
  seq: 2,
  eventId: eventId(2),
  type: "message.posted",
  author: { type: "agent", id: ATLAS },
  payload: { replyToSeq: 1, ...payload },
  createdAt: "2026-10-02T10:01:00.000Z",
});
const cited = { documentId: "doc-1", dataSourceId: DATA_SOURCE };
const ROADMAP = {
  ...cited,
  number: 1,
  sourceKind: "notion",
  title: "Roadmap",
  snippet: "Onboarding drop-off at step 3 is 38%, above the 25% target.",
  sourceUrl: "https://www.notion.so/roadmap-1",
};
const PRICING = {
  ...cited,
  number: 2,
  sourceKind: "google_drive",
  title: "Pricing review",
  snippet: "The copy of the new pricing page is waiting for legal.",
  sourceUrl: "https://docs.google.com/document/d/pricing",
};
const SUPPORT = {
  ...cited,
  number: 3,
  sourceKind: "file",
  title: "Support plan.pdf",
  snippet: "There is no runbook for the new plan yet.",
  fileId: FILE_ID,
};

function renderReply(payload: Record<string, unknown>) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [question, reply(payload)], lastSeq: 2 } },
  });
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
}

const replyText = async () => {
  const article = (await screen.findAllByRole("article")).find((each) => each.dataset.actor === "agent");
  if (!article) throw new Error("no agent reply");
  return article;
};

// fails if: the mark shows as text, or the citation does not show the passage kept in it on hover
it("a message with a citation shows the number and, on hover, the passage", async () => {
  renderReply({ text: "Onboarding drop-off is above target. :cite[1]", citations: [ROADMAP] });

  const article = await replyText();
  expect(within(article).getByTestId("message-text").textContent).not.toContain(":cite[");
  const citation = within(article).getByRole("link", { name: "Source 1: Roadmap, Notion" });
  expect(citation.querySelector("[data-source]")?.getAttribute("data-source")).toBe("notion");

  fireEvent.pointerEnter(citation);

  expect(await screen.findByText("Onboarding drop-off at step 3 is 38%, above the 25% target.")).toBeTruthy();
});

// fails if: the keyboard cannot reach the passage, a source opens in this tab or at the wrong place, or the icon is not
// the one of its source
it("focusing a number shows the passage, and each opens its origin in another tab with the icon of its source", async () => {
  renderReply({
    text: "Drop-off is high. :cite[1] Pricing waits on legal. :cite[2] Support has no runbook. :cite[3]",
    citations: [ROADMAP, PRICING, SUPPORT],
  });

  const article = await replyText();
  const file = within(article).getByRole("link", { name: "Source 3: Support plan.pdf, Files" });
  fireEvent.focus(file);
  expect(await screen.findByText("There is no runbook for the new plan yet.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open file" }).getAttribute("href")).toBe(
    `/api/rooms/${ROOM_ID}/messages/2/citations/3/file`,
  );

  const opened = [1, 2, 3].map((number) => {
    const link = within(article).getByRole("link", { name: new RegExp(`^Source ${number}:`) });
    return [
      link.getAttribute("href"),
      link.getAttribute("target"),
      link.querySelector("[data-source]")?.getAttribute("data-source"),
    ];
  });
  expect(opened).toEqual([
    ["https://www.notion.so/roadmap-1", "_blank", "notion"],
    ["https://docs.google.com/document/d/pricing", "_blank", "google_drive"],
    [`/api/rooms/${ROOM_ID}/messages/2/citations/3/file`, "_blank", "file"],
  ]);
});

// fails if: a source cited twice shows twice, or the list does not follow the numbers
it("the list at the end of the message has each cited source once, in the order of the numbers", async () => {
  renderReply({
    text: "Drop-off is high :cite[1]. Pricing and support :cite[2,3]. Again, drop-off :cite[1].",
    citations: [SUPPORT, ROADMAP, PRICING],
  });

  const article = await replyText();
  expect(
    within(article)
      .getAllByRole("link", { name: /^Source / })
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([
    "Source 1: Roadmap, Notion",
    "Source 2: Pricing review, Google Drive",
    "Source 3: Support plan.pdf, Files",
    "Source 1: Roadmap, Notion",
  ]);
  const sources = within(article).getByRole("region", { name: "Sources" });
  expect(
    within(sources)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["1NRoadmapNotion", "2Pricing reviewGoogle Drive", "3Support plan.pdfFiles"]);
});

// fails if: a reply posted before #250, without citations, reads differently than it did
it("an agent's reply without citations reads as before, with no number and no list of sources", async () => {
  renderReply({ text: "Friday works for the review." });

  const article = await replyText();
  expect(within(article).getByTestId("message-text").textContent).toBe("Friday works for the review.");
  expect(within(article).queryByRole("region", { name: "Sources" })).toBeNull();
  expect(within(article).queryAllByRole("link")).toEqual([]);
});

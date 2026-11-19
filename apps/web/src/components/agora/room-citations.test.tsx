import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { RoomView } from "./room-view.tsx";

// #259: an agent's reply shows its citations (#250, D15 of epic #2): the number inline with the icon of the source,
// the passage kept in the citation on hover or keyboard focus, the origin opened in another tab, and the sources cited
// at the end of the message.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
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

const STATES = `/api/rooms/${ROOM_ID}/citations?seqs=2`;
const NO_STATES = { status: 200, body: { messages: [] } };

function renderReply(payload: Record<string, unknown>, states: Parameters<typeof fakeApiFetch>[0][string] = NO_STATES) {
  const live = fakeRealtime();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [question, reply(payload)], lastSeq: 2 } },
    // #285: what the citations are now is read apart from the log, which never changes.
    ...(payload.citations === undefined ? {} : { [STATES]: states }),
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { ...api, live };
}

const replyText = async () => {
  const article = (await screen.findAllByRole("article")).find((each) => each.dataset.actor === "agent");
  if (!article) throw new Error("no agent reply");
  return article;
};

/** #435: "N sources" at the end of the reply opens Room context, whose list of sources is the reply's. */
const openSources = (article: HTMLElement, label: string) => {
  fireEvent.click(within(article).getByRole("button", { name: label }));
  const panel = screen.getByRole("complementary", { name: "Sources" });
  return within(panel).getByRole("region", { name: "Sources" });
};

// fails if: Sources in a Room loses its shared access explanation or uses the personal conversation's scope or title
it("a Room's sources explain that answers use what every member can read, under the Room's name", async () => {
  renderReply({ text: "Onboarding needs attention. :cite[1]", citations: [ROADMAP] });

  openSources(await replyText(), "1 source");

  const panel = screen.getByRole("complementary", { name: "Sources" });
  expect(within(panel).getByText("Agents answer only from what every member of the Room can read.")).toBeVisible();
  expect(panel).toHaveTextContent("Launch plan ·");
  expect(within(panel).getByRole("button", { name: "Back to Room details" })).toBeVisible();
});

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
it("N sources at the end of the message opens Room context with each cited source once, in the order of the numbers", async () => {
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
  expect(within(article).queryByRole("region", { name: "Sources" })).toBeNull();
  const sources = openSources(article, "3 sources");
  expect(
    within(sources)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["1RoadmapNotion", "2Pricing reviewGoogle Drive", "3Support plan.pdfFiles"]);
  expect(screen.getByRole("heading", { name: "Sources", level: 2 })).toBeVisible();
});

// fails if: with Sources in the panel, the panel icon claims Room details are open, or does not bring them
it("with Sources in the panel, the panel icon says Room details are closed and opens them in its place", async () => {
  renderReply({ text: "Onboarding drop-off is above target. :cite[1]", citations: [ROADMAP] });
  openSources(await replyText(), "1 source");
  const icon = screen.getByRole("button", { name: "Room details" });
  expect(icon).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(icon);

  expect(await screen.findByRole("complementary", { name: "Room details" })).toBeVisible();
  expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  expect(icon).toHaveAttribute("aria-expanded", "true");
});

// fails if: a reply posted before #250, without citations, reads differently than it did
it("an agent's reply without citations reads as before, with no number and no list of sources", async () => {
  renderReply({ text: "Friday works for the review." });

  const article = await replyText();
  expect(within(article).getByTestId("message-text").textContent).toBe("Friday works for the review.");
  expect(within(article).queryByRole("region", { name: "Sources" })).toBeNull();
  expect(within(article).queryByRole("button", { name: /sources?$/ })).toBeNull();
  expect(within(article).queryAllByRole("link")).toEqual([]);
});

// fails if: a citation of a document deleted at the source still opens it or does not say so, or the card and the list
// leave out where each document is (#285)
it("a citation of a document deleted at the source says so and opens nothing; each source says where it is", async () => {
  const api = renderReply(
    {
      text: "Annual plans keep the price :cite[1] and the copy waits on legal :cite[2].",
      citations: [ROADMAP, PRICING],
    },
    {
      status: 200,
      body: {
        messages: [
          {
            seq: 2,
            citations: [
              { number: 1, location: "Product wiki", deletedAtSource: true, uploadedBy: null },
              { number: 2, location: "agora-admin@acme.test", deletedAtSource: false, uploadedBy: null },
            ],
          },
        ],
      },
    },
  );

  const article = await replyText();
  const deleted = await within(article).findByRole("button", { name: "Source 1: Roadmap, Notion, deleted in Notion" });
  expect(within(article).queryByRole("link", { name: /^Source 1:/ })).toBeNull();
  fireEvent.focus(deleted);
  const note = await screen.findByText("This is the passage the agent read before the document was deleted.");
  const card = note.closest<HTMLElement>("[data-slot='hover-card-content']");
  if (!card) throw new Error("no card");
  expect(within(card).getByText("Notion · Product wiki")).toBeTruthy();
  expect(within(card).getByText("Deleted in Notion")).toBeTruthy();
  expect(within(card).queryByRole("link", { name: "Open in Notion" })).toBeNull();

  const sources = openSources(article, "2 sources");
  const [first, second] = within(sources).getAllByRole("listitem");
  expect(first?.textContent).toBe("1RoadmapNotion · Product wikiDeleted in Notion");
  expect(first?.querySelector("a")).toBeNull();
  expect(second?.textContent).toBe("2Pricing reviewGoogle Drive · agora-admin@acme.test");
  expect(second?.querySelector("a")?.getAttribute("href")).toBe("https://docs.google.com/document/d/pricing");
  // Once per page of the log, never once per citation.
  expect(api.requests.filter((request) => request.includes("/citations"))).toEqual([`GET ${STATES}`]);
});

// fails if: after a failed reading the citations are never asked again, so a document deleted at the source stays
// clickable until the page reloads
it("after the reading of the citations fails, the next message of the Room asks again", async () => {
  const api = renderReply({ text: "Annual plans keep the price :cite[1].", citations: [ROADMAP] }, [
    { status: 500, body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" } },
    {
      status: 200,
      body: {
        messages: [
          { seq: 2, citations: [{ number: 1, location: "Product wiki", deletedAtSource: true, uploadedBy: null }] },
        ],
      },
    },
  ]);
  const article = await replyText();
  await waitFor(() =>
    expect(api.requests.filter((request) => request.includes("/citations"))).toEqual([`GET ${STATES}`]),
  );
  expect(within(article).getByRole("link", { name: "Source 1: Roadmap, Notion" })).toBeTruthy();

  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  const next = {
    seq: 3,
    eventId: eventId(3),
    type: "message.posted",
    author: { type: "user", id: ADA.id },
    payload: { text: "Thanks" },
    createdAt: "2026-10-02T10:02:00.000Z",
  };
  act(() => source.emit("room.event", { roomId: ROOM_ID, event: next }, "3"));

  expect(
    await within(article).findByRole("button", { name: "Source 1: Roadmap, Notion, deleted in Notion" }),
  ).toBeTruthy();
  expect(within(article).queryByRole("link", { name: /^Source 1:/ })).toBeNull();
  expect(api.requests.filter((request) => request.includes("/citations"))).toEqual([`GET ${STATES}`, `GET ${STATES}`]);
});

// fails if: the citation of a file sent does not say who sent it, in the card and in the list of sources (#298)
it("a citation of a file sent says who sent it", async () => {
  renderReply(
    { text: "There is no runbook yet :cite[3].", citations: [SUPPORT] },
    {
      status: 200,
      body: {
        messages: [
          { seq: 2, citations: [{ number: 3, location: null, deletedAtSource: false, uploadedBy: "Ana Souza" }] },
        ],
      },
    },
  );

  const article = await replyText();
  const sources = openSources(article, "1 source");
  await waitFor(() =>
    expect(within(sources).getByRole("listitem").textContent).toBe("3Support plan.pdfFiles · Uploaded by Ana Souza"),
  );
});

// fails if: a file of a Collection's own folder reads as the workspace's Files, in the number or the list
// (#955)
it("a citation of a file of a Collection's folder names Collection files, with who sent it", async () => {
  const folderState = (deletedAtSource: boolean) => ({
    number: 3,
    location: null,
    deletedAtSource,
    uploadedBy: "Ana Souza",
    inCollectionFolder: true,
  });
  renderReply(
    { text: "There is no runbook yet :cite[3].", citations: [SUPPORT] },
    { status: 200, body: { messages: [{ seq: 2, citations: [folderState(false)] }] } },
  );

  const article = await replyText();
  const sources = openSources(article, "1 source");
  await waitFor(() =>
    expect(within(sources).getByRole("listitem").textContent).toBe(
      "3Support plan.pdfCollection files · Uploaded by Ana Souza",
    ),
  );
  expect(within(article).getByRole("link", { name: "Source 3: Support plan.pdf, Collection files" })).toBeTruthy();
});

// fails if: a file deleted from a Collection's folder says it was deleted from Files (#955)
it("a citation of a file deleted from a Collection's folder says it was deleted from Collection files", async () => {
  renderReply(
    { text: "There is no runbook yet :cite[3].", citations: [SUPPORT] },
    {
      status: 200,
      body: {
        messages: [
          {
            seq: 2,
            citations: [
              { number: 3, location: null, deletedAtSource: true, uploadedBy: null, inCollectionFolder: true },
            ],
          },
        ],
      },
    },
  );

  const article = await replyText();
  expect(
    await within(article).findByRole("button", {
      name: "Source 3: Support plan.pdf, Collection files, deleted from Collection files",
    }),
  ).toBeTruthy();
});

// fails if: the reply does not show the version of the agent that wrote it, or shows one for a reply written before the
// version travelled with it (#435)
it.each([
  { agentVersion: 3, tag: "v3" },
  { agentVersion: undefined, tag: null },
])("the reply shows v{n} of the agent that wrote it beside the Agent badge: $tag", async ({ agentVersion, tag }) => {
  renderReply({ text: "Friday works for the review.", ...(agentVersion !== undefined && { agentVersion }) });

  const article = await replyText();
  const header = within(article).getByText("Agent").parentElement;
  if (!header) throw new Error("no header");
  if (tag === null) expect(within(header).queryByText(/^v\d+$/)).toBeNull();
  else expect(within(header).getByText(tag)).toHaveAttribute("title", "The version of Atlas that wrote this reply");
});

// fails if: Sources does not identify its answer or cannot lead back to Room details
it("Sources identifies the agent and answer and returns to Room details", async () => {
  renderReply({ text: "Drop-off is high :cite[1].", citations: [ROADMAP] });
  const article = await replyText();
  openSources(article, "1 source");
  const sources = screen.getByRole("complementary", { name: "Sources" });
  expect(within(sources).getByText("Atlas · selected answer")).toBeVisible();
  expect(within(sources).getByText("Drop-off is high .")).toBeVisible();
  expect(within(sources).getByRole("button", { name: "View answer" })).toBeVisible();
  const back = within(sources).getByRole("button", { name: "Back to Room details" });
  back.focus();
  fireEvent.click(back);
  const details = await screen.findByRole("complementary", { name: "Room details" });
  expect(details).toBeVisible();
  expect(within(details).getByRole("region", { name: "People" })).toBeVisible();
  expect(details.contains(document.activeElement)).toBe(true);
  const title = within(details).getByRole("heading", { name: "Room details", level: 2 });
  expect(title.tabIndex).toBe(-1);
  fireEvent.keyDown(document.activeElement ?? details, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
});

// fails if: View answer does not return focus to the selected answer's source trigger
it("View answer closes Sources and focuses the selected answer", async () => {
  renderReply({ text: "Drop-off is high :cite[1].", citations: [ROADMAP] });
  const article = await replyText();
  openSources(article, "1 source");
  fireEvent.click(screen.getByRole("button", { name: "View answer" }));
  expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  await waitFor(() => expect(within(article).getByRole("button", { name: "1 source" })).toHaveFocus());
});

// fails if: "N sources" does not say it expands what it controls, or opening it leaves a screen reader unaware (#687)
it("N sources says whether it shows the sources, controls them, and moves the focus to them when it opens", async () => {
  renderReply({ text: "Drop-off is high :cite[1].", citations: [ROADMAP] });
  const article = await replyText();
  const toggle = within(article).getByRole("button", { name: "1 source" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).not.toHaveAttribute("aria-controls");

  const sources = openSources(article, "1 source");

  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAttribute("aria-controls", sources.id);
  expect(sources.contains(document.activeElement)).toBe(true);
});

// fails if: choosing another answer keeps the first answer's identity or restores focus to its trigger
it("choosing another answer replaces Sources and closing returns to that answer", async () => {
  const api = renderReply({ text: "First answer :cite[1].", citations: [ROADMAP] });
  const first = await replyText();
  openSources(first, "1 source");
  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() =>
    source.emit(
      "room.event",
      {
        roomId: ROOM_ID,
        event: { ...reply({ text: "Second answer :cite[2].", citations: [PRICING] }), seq: 3, eventId: eventId(3) },
      },
      "3",
    ),
  );
  await waitFor(() => expect(document.querySelector('article[data-seq="3"]')).not.toBeNull());
  const second = screen.getAllByRole("article").find((article) => article.dataset.seq === "3");
  if (!second) throw new Error("no second answer");
  const toggle = within(second).getByRole("button", { name: "1 source" });
  fireEvent.click(toggle);
  const sources = screen.getByRole("complementary", { name: "Sources" });
  expect(within(sources).getByText("Second answer .")).toBeVisible();
  expect(within(sources).queryByText("First answer .")).toBeNull();
  expect(within(within(sources).getByRole("region", { name: "Sources" })).getByRole("listitem")).toHaveTextContent(
    "Pricing review",
  );
  fireEvent.click(within(sources).getByRole("button", { name: "Close Sources" }));
  await waitFor(() => expect(toggle).toHaveFocus());
});

// fails if: a delayed return to the answer steals focus from a newly opened details panel
it.each(["before the frame", "while revealing"])("opening Room details cancels a pending return %s", async (stage) => {
  renderReply({ text: "The answer :cite[1].", citations: [ROADMAP] });
  openSources(await replyText(), "1 source");
  const reveal = Promise.withResolvers<void>();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => reveal.promise);
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Close Sources" }));
    if (stage === "while revealing") act(() => vi.advanceTimersByTime(32));
    fireEvent.click(screen.getByRole("button", { name: "Launch plan" }));
    act(() => vi.advanceTimersByTime(32));
    await act(async () => reveal.resolve());
    const details = screen.getByRole("complementary", { name: "Room details" });
    expect(within(details).getByRole("heading", { name: "Room details", level: 2 })).toHaveFocus();
    if (stage === "before the frame") expect(scroll).not.toHaveBeenCalledWith({ block: "nearest" });
  } finally {
    vi.useRealTimers();
    scroll.mockRestore();
  }
});

// jsdom has no viewport layout; activate the application's actual narrow-screen CSS rules.
function applyNarrowScreenRules(rules: CSSRuleList) {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSMediaRule && rule.conditionText === "(width < 80rem)") rule.media.mediaText = "all";
    if (rule instanceof CSSMediaRule || rule instanceof CSSStyleRule) applyNarrowScreenRules(rule.cssRules);
  }
}

// fails if: Sources leaves the narrow conversation exposed or View answer does not restore it
it("a narrow screen shows Sources in place of the conversation and View answer restores it", async () => {
  applyAppStyles();
  for (const sheet of Array.from(document.styleSheets)) applyNarrowScreenRules(sheet.cssRules);
  renderReply({ text: "The answer :cite[1].", citations: [ROADMAP] });
  const article = await replyText();
  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("flex");
  openSources(article, "1 source");
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("none");
  fireEvent.click(screen.getByRole("button", { name: "View answer" }));
  expect(getComputedStyle(conversation.parentElement ?? conversation).display).toBe("flex");
  await waitFor(() => expect(within(article).getByRole("button", { name: "1 source" })).toHaveFocus());
});

// fails if: opening a memory citation navigates to raw API data instead of loading, scrolling and highlighting its message
it.each(["inline", "sources", "sources on a narrow screen"] as const)(
  "a memory citation opens its source in the chat from %s",
  async (from) => {
    if (from === "sources on a narrow screen") {
      applyAppStyles();
      for (const sheet of Array.from(document.styleSheets)) applyNarrowScreenRules(sheet.cssRules);
      const matchMedia = window.matchMedia;
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(max-width: 1279px)",
      }));
    }
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    renderReply({
      text: "We should check the launch :cite[1].",
      citations: [
        {
          number: 1,
          sourceKind: "room_memory",
          kind: "decision",
          title: "Current decision",
          snippet: "Check the launch",
          workspaceId: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1",
          roomId: ROOM_ID,
          memoryId: "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a2",
          versionId: "memory_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a2",
          status: "active",
          confirmedBy: null,
          recordedAt: question.createdAt,
          validFrom: question.createdAt,
          validTo: null,
          sources: [{ seq: 1, at: question.createdAt }],
        },
      ],
    });
    const article = await replyText();
    const target = document.querySelector('[data-seq="1"]');
    expect(target).not.toBeNull();
    const source =
      from === "inline"
        ? within(article).getByRole("link", { name: "Source 1: Decision, Room memory" })
        : within(openSources(article, "1 source")).getByRole("link", { name: /Decision/ });
    expect(source).not.toHaveAttribute("target", "_blank");
    fireEvent.click(source);
    await waitFor(() => expect(target).toHaveAttribute("data-highlighted", "true"));
    expect(scrolled.mock.contexts).toContain(target);
    if (from === "sources on a narrow screen")
      expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull();
  },
);

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import {
  NO_ROOMS,
  ROOM_A,
  ROOMS,
  renderApp as renderAppAt,
  roomDetail,
  SIGNED_IN,
  sidebar as sidebarNow,
  USER,
} from "../testing/render-app.tsx";

// ADR-0086, #801: the personal chat in Work: the home, the history in the sidebar and the conversation, drawn by the
// Room's own components.

beforeEach(() => vi.stubEnv("VITE_PERSONAL_CHAT", "true"));

const OLDER = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  title: "Older question",
  createdAt: "2026-10-01T10:00:00.000Z",
};
const NEWER = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
  title: "Plan the launch",
  createdAt: "2026-10-05T10:00:00.000Z",
};
const THIRD = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3",
  title: "From the next page",
  createdAt: "2026-09-01T10:00:00.000Z",
};
const METIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const LISTED = { status: 200, body: { conversations: [NEWER, OLDER] } };
const base = { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/conversations": LISTED };
const at = "2026-10-05T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const message = (seq: number, text: string) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text },
  createdAt: at,
});
const reply = (seq: number, text: string) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "agent", id: METIS },
  payload: { text, agentVersion: 1 },
  createdAt: at,
});
const run = (seq: number, status: string, triggerSeq: number) => ({
  seq,
  eventId: eventId(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: METIS, triggerSeq, status },
  createdAt: at,
});
const opened = (conversation: typeof NEWER, events: Array<{ seq: number }> = []) => ({
  [`/api/conversations/${conversation.id}`]: { status: 200, body: { ...conversation, lastSeq: events.length } },
  [`/api/rooms/${conversation.id}/events`]: { status: 200, body: { events, lastSeq: events.length } },
});

/** The app at `path`, with the address there too: a move inside Work shows on it. */
const renderApp = (routes: Parameters<typeof renderAppAt>[0], path = "/") => {
  window.history.replaceState(null, "", path);
  return renderAppAt(routes, path);
};
const sidebar = () => screen.findByRole("navigation", { name: "Sidebar" });

const articleOf = async (text: string) => {
  const article = (await screen.findByText(text)).closest("article");
  if (!article) throw new Error(`No message reads ${text}`);
  return article;
};

const openMenuOf = async (title: string) => {
  fireEvent.keyDown(await within(await sidebar()).findByRole("button", { name: `Actions for ${title}` }), {
    key: "Enter",
  });
  return screen.findByRole("menu");
};

// fails if: the history is out of order, is missing in Work, shows in Library, or has no way to the older ones
it("Work lists the person's conversations, the most recent first, and brings more on demand", async () => {
  const { api } = renderApp({
    ...base,
    "/api/conversations": { status: 200, body: { conversations: [NEWER, OLDER], next: OLDER.id } },
    [`/api/conversations?before=${OLDER.id}`]: { status: 200, body: { conversations: [THIRD] } },
    "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
    "/api/agents/models": { status: 200, body: { models: [] } },
  });
  const list = await screen.findByRole("list", { name: "Conversations" });
  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Plan the launch", `/conversations/${NEWER.id}`],
    ["Older question", `/conversations/${OLDER.id}`],
  ]);
  expect(within(await sidebar()).getByRole("link", { name: "New conversation" })).toHaveAttribute(
    "href",
    "/conversations",
  );

  fireEvent.click(within(await sidebar()).getByRole("button", { name: "Show more conversations" }));
  await within(list).findByRole("link", { name: "From the next page" });
  expect(api.requests).toContain(`GET /api/conversations?before=${OLDER.id}`);
  expect(within(await sidebar()).queryByRole("button", { name: "Show more conversations" })).toBeNull();

  await openSidebarArea("Library");
  await screen.findByRole("searchbox", { name: "Search agents" });
  expect(within(await sidebar()).queryByRole("list", { name: "Conversations" })).toBeNull();
  expect(within(await sidebar()).queryByRole("link", { name: "New conversation" })).toBeNull();
});

// fails if: a list that could not be read reads as empty, or Try again does not read it again
it("a history that could not be read says so and is read again", async () => {
  renderApp({
    ...base,
    "/api/conversations": [{ status: 500, body: {} }, LISTED],
  });
  const line = await within(await sidebar()).findByText("Agora couldn't load this.");
  expect(line).toBeVisible();
  fireEvent.click(within(await sidebar()).getByRole("button", { name: "Try again" }));
  expect(await within(await sidebar()).findByRole("link", { name: "Plan the launch" })).toBeVisible();
});

// fails if: the home names no one, its composer asks for a Room, it shows Room actions, or a suggestion sends at once
it("New conversation opens the home, ready to ask Metis, and a suggestion only fills the message", async () => {
  const { api } = renderApp({ ...base, "/api/rooms": ROOMS });
  fireEvent.click(await within(await sidebar()).findByRole("link", { name: "New conversation" }));

  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(window.location.pathname).toBe("/conversations");
  expect(within(await sidebar()).getByRole("link", { name: "New conversation" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const composer = screen.getByRole("textbox", { name: "Message" });
  expect(composer).toHaveAttribute("placeholder", "Ask Metis…");
  await waitFor(() => expect(composer).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Mention someone" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Add people/ })).toBeNull();

  const suggestions = screen.getByRole("list", { name: "Suggested questions" });
  fireEvent.click(
    within(suggestions).getByRole("button", { name: "Help me plan an agent for a task I keep repeating" }),
  );
  expect(composer).toHaveValue("Help me plan an agent for a task I keep repeating");
  expect(composer).toHaveFocus();
  expect(api.requests.filter((request) => request.startsWith("POST"))).toEqual([]);
});

// fails if: the first message does not create the conversation with its cut title, is not the conversation's first
// message, or the person stays on the home with the conversation out of the history
it("the first message creates the conversation, titled by it, and opens it", async () => {
  const created = { id: THIRD.id, title: "Summarize this week", createdAt: at };
  const { api } = renderApp(
    {
      ...base,
      "POST /api/conversations": { status: 201, body: created },
      ...opened(created),
      [`POST /api/rooms/${created.id}/messages`]: { status: 201, body: message(1, "Summarize this week\nand next") },
    },
    "/conversations",
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Summarize this week\nand next" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Summarize this week" })).toBeVisible();
  expect(window.location.pathname).toBe(`/conversations/${created.id}`);
  expect(api.requests).toContain("POST /api/conversations");
  expect(api.bodies).toContainEqual({ title: "Summarize this week" });
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${created.id}/messages`));
  expect(await screen.findByText(/and next/)).toBeVisible();
  expect(
    within(within(await sidebar()).getByRole("list", { name: "Conversations" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Summarize this week", "Plan the launch", "Older question"]);
  expect(within(await sidebar()).getByRole("link", { name: "Summarize this week" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

// fails if: a conversation that could not be created loses what the person wrote or says nothing
it("a conversation that could not be created gives the message back and says so", async () => {
  renderApp({ ...base, "POST /api/conversations": { status: 500, body: {} } }, "/conversations");
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Keep this text" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the conversation. Try again.");
  expect(composer).toHaveValue("Keep this text");
  expect(window.location.pathname).toBe("/conversations");
});

// fails if: a Room's action, name or reading shows in a conversation, the reply is not Metis's, or the workspace exit
// the log keeps (founder's decision of 2026-11-04) shows in it
it("a conversation shows only its messages, with Metis answering and no action of a Room", async () => {
  const left = {
    seq: 2,
    eventId: eventId(2),
    type: "member.removed",
    author: { type: "user", id: USER.id },
    payload: { userId: USER.id, name: USER.name },
    createdAt: at,
  };
  const back = {
    seq: 3,
    eventId: eventId(3),
    type: "member.added",
    author: { type: "user", id: USER.id },
    payload: { userId: USER.id, name: USER.name },
    createdAt: at,
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "How do Rooms work?"), left, back, run(4, "done", 1), reply(5, "They are shared.")]),
    },
    `/conversations/${NEWER.id}`,
  );
  expect(await screen.findByRole("heading", { level: 1, name: "Plan the launch" })).toBeVisible();
  const conversation = await screen.findByRole("log", { name: "Conversation" });
  const answer = await within(conversation).findByText("They are shared.");
  expect(answer.closest("article")).toHaveTextContent("Metis");
  expect(within(conversation).getAllByRole("article")).toHaveLength(2);
  expect(conversation).not.toHaveTextContent(/added|removed|left/i);

  expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("placeholder", "Ask Metis…");
  for (const name of ["Mention someone", "Add people", "Add agent", "Archive Room", "Leave Room", "Join Room"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("button", { description: "Open Room details" })).toBeNull();
  expect(within(await sidebar()).getByRole("link", { name: "Plan the launch" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Reopening Work goes to the last Room, never to a conversation.
  expect(Object.keys(localStorage).filter((key) => key.startsWith("agora:last-room"))).toEqual([]);
});

// fails if: the address of Room settings opens its panel on a conversation
it("the address of Room settings opens nothing on a conversation", async () => {
  renderApp({ ...base, ...opened(NEWER) }, `/conversations/${NEWER.id}?settings=people`);
  await screen.findByRole("heading", { level: 1, name: "Plan the launch" });
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
});

// fails if: a conversation's run has no Stop, or it does not name Metis, since no agent of the Room is there to name it
it("a run at work says Metis on its line, with Stop", async () => {
  const { api } = renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Long question"), run(2, "working", 1)]),
    },
    `/conversations/${NEWER.id}`,
  );
  const line = await screen.findByRole("status", { name: "Agents working" });
  expect(line).toHaveTextContent("Metis");
  fireEvent.click(within(line).getByRole("button", { name: "Stop" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Stop Metis?" });
  expect(within(dialog).getByRole("button", { name: "Stop" })).toBeVisible();
  expect(api.requests.some((request) => request.includes("/stop"))).toBe(false);
});

// fails if (ADR-0097): what was written during a run has no sign that it waits, the run's message loses its Stop, or
// the sign stays when no run works anymore
it("what was written while a run works waits for the next one, and says so on the last message only", async () => {
  // Written long enough ago that the label's quick wait (#873) is over.
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  const { live } = renderApp(
    { ...base, ...opened(NEWER, [old(1, "First"), run(2, "working", 1), old(3, "Second"), old(4, "Third")]) },
    `/conversations/${NEWER.id}`,
  );
  const article = articleOf;
  expect(await screen.findByRole("status", { name: "Agents working" })).toHaveTextContent("Metis");
  expect(within(await article("First")).queryByText("Queued")).toBeNull();
  expect(within(await article("Second")).queryByText("Queued")).toBeNull();
  expect(within(await article("Third")).getByText("Queued")).toBeVisible();
  expect(within(await article("Third")).queryByRole("button", { name: /Stop|Remove from queue/ })).toBeNull();

  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => source.emit("room.event", { roomId: NEWER.id, event: run(5, "done", 1) }));
  await waitFor(async () => expect(within(await article("Third")).queryByText("Queued")).toBeNull());
});

// fails if: a conversation that is not the person's, or a Room at a conversation's address, opens at all
it.each([
  [
    "a conversation not theirs",
    `/conversations/${OLDER.id}`,
    `/api/conversations/${OLDER.id}`,
    `/api/rooms/${OLDER.id}/events`,
  ],
  ["a Room", `/conversations/${ROOM_A.id}`, `/api/conversations/${ROOM_A.id}`, `/api/rooms/${ROOM_A.id}/events`],
])("%s at a conversation's address reads Conversation not found", async (_case, path, read, events) => {
  renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [read]: { status: 404, body: { code: "not_found", title: "Not found" } },
      [events]: { status: 404, body: { code: "not_found", title: "Not found" } },
    },
    path,
  );
  expect(await screen.findByRole("heading", { name: "Conversation not found" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

it("an address that names no conversation reads Conversation not found", async () => {
  renderApp(base, "/conversations/%E0%A4%A");
  expect(await screen.findByRole("heading", { name: "Conversation not found" })).toBeVisible();
});

// fails if: rename does not reach the API with the new title, or the history and the header keep the old one
it("Rename gives the conversation a new title, in the history and in its header", async () => {
  const { api } = renderApp(
    {
      ...base,
      ...opened(NEWER),
      [`PATCH /api/conversations/${NEWER.id}`]: { status: 200, body: { ...NEWER, title: "Launch notes" } },
    },
    `/conversations/${NEWER.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Plan the launch" });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), { target: { value: "Launch notes" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Launch notes" })).toBeVisible();
  expect(within(await sidebar()).getByRole("link", { name: "Launch notes" })).toBeVisible();
  expect(api.bodies).toContainEqual({ title: "Launch notes" });
});

// fails if: an empty title reaches the API, or a failure closes the dialog and keeps the text from the person
it("Rename refuses an empty title and keeps the dialog open on a failure", async () => {
  const { api } = renderApp({
    ...base,
    [`PATCH /api/conversations/${NEWER.id}`]: { status: 500, body: {} },
  });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  const title = within(dialog).getByRole("textbox", { name: "Title" });
  fireEvent.change(title, { target: { value: "   " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByText("Enter a title for the conversation.")).toBeVisible();
  expect(api.requests.some((request) => request.startsWith("PATCH"))).toBe(false);

  fireEvent.change(title, { target: { value: "Better" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't rename the conversation. Try again.");
  expect(title).toHaveValue("Better");
});

// fails if: delete does not ask first, leaves the open conversation on screen, or keeps it in the history
it("Delete asks first, removes the conversation from the history and leaves it for the home", async () => {
  const { api } = renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Secret plan")]),
      [`DELETE /api/conversations/${NEWER.id}`]: { status: 204, body: null },
    },
    `/conversations/${NEWER.id}`,
  );
  await screen.findByText("Secret plan");
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Plan the launch?" });
  expect(api.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(window.location.pathname).toBe("/conversations");
  expect(screen.queryByText("Secret plan")).toBeNull();
  expect(within(await sidebar()).queryByRole("link", { name: "Plan the launch" })).toBeNull();
  expect(within(await sidebar()).getByRole("link", { name: "Older question" })).toBeVisible();
});

// fails if: deleting another conversation closes the one open, or the focus is lost with the row that opened the menu
it("Delete of another conversation keeps the one open and leaves the focus in the sidebar", async () => {
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Still here")]),
      [`DELETE /api/conversations/${OLDER.id}`]: { status: 204, body: null },
    },
    `/conversations/${NEWER.id}`,
  );
  await screen.findByText("Still here");
  fireEvent.click(within(await openMenuOf("Older question")).getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Older question?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(within(sidebarNow()).queryByRole("link", { name: "Older question" })).toBeNull());
  expect(screen.getByText("Still here")).toBeVisible();
  expect(window.location.pathname).toBe(`/conversations/${NEWER.id}`);
  await waitFor(() => expect(within(sidebarNow()).getByRole("link", { name: "New conversation" })).toHaveFocus());
});

// fails if: the person cannot reopen a conversation from the history, with what it holds
it("a conversation reopens from the history, with its messages", async () => {
  const { api } = renderApp({
    ...base,
    ...opened(OLDER, [message(1, "Earlier message"), run(2, "done", 1), reply(3, "Earlier answer")]),
  });
  fireEvent.click(await within(await sidebar()).findByRole("link", { name: "Older question" }));
  expect(await screen.findByText("Earlier answer")).toBeVisible();
  expect(window.location.pathname).toBe(`/conversations/${OLDER.id}`);
  expect(api.requests).toContain(`GET /api/conversations/${OLDER.id}`);
  // A conversation is not read as a Room: a Room at this address is not found (ADR-0086).
  expect(api.requests).not.toContain(`GET /api/rooms/${OLDER.id}`);
});

// fails if: From conversation sends by itself, or leaves no message ready
it("From conversation opens the home with a message ready, and nothing is sent", async () => {
  const { api } = renderApp(base, "/conversations/new/skill");

  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue("Help me create a new skill");

  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
});

// fails if: a proposal does not show in its conversation, or Create does not lead to the item's page
it("a proposal of Metis shows on its card in the conversation, and Create leads to the Skill's page", async () => {
  const SKILL = "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
  const PROPOSAL = "proposal_0199e5c2-7f3a-7b4c-8d5e-000000000002";
  const proposed = {
    seq: 2,
    eventId: eventId(2),
    type: "creation.proposed",
    author: { type: "agent", id: METIS },
    payload: {
      proposalId: PROPOSAL,
      proposal: {
        kind: "skill",
        name: "Refunds",
        description: "",
        whenToUse: "When a customer asks.",
        instructions: "Check the order.",
        tools: [],
      },
    },
    createdAt: at,
  };
  const skill = {
    id: SKILL,
    name: "Refunds",
    description: "",
    whenToUse: "When a customer asks.",
    instructions: "Check the order.",
    version: 1,
    archived: false,
    editedAt: at,
    tools: [],
    usedBy: [],
    origin: "workspace",
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Help me create a new skill"), proposed]),
      [`POST /api/conversations/${NEWER.id}/proposals/${PROPOSAL}/accept`]: {
        status: 200,
        body: { kind: "skill", skill },
      },
      [`/api/library/skills/${SKILL}`]: { status: 200, body: skill },
      "/api/library/skills": { status: 200, body: { skills: [skill] } },
    },
    `/conversations/${NEWER.id}`,
  );

  const card = await screen.findByRole("region", { name: "Skill proposal" });
  expect(within(card).getByText("Not created")).toBeVisible();

  fireEvent.click(within(card).getByRole("button", { name: "Create" }));

  await waitFor(() => expect(window.location.pathname).toBe(`/library/skills/${SKILL}`));
});

// fails if: a file cannot be attached on the home for lack of a conversation, a second one is created for the message,
// or the conversation keeps no title once the message names it
it("a file on the home starts the conversation, and the message that goes with it names it", async () => {
  const created = { id: THIRD.id, title: null, createdAt: at };
  const titled = { ...created, title: "Read this plan" };
  const file = { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1", name: "Plan.md", kind: "md", sizeBytes: 6 };
  const { api } = renderApp(
    {
      ...base,
      "POST /api/conversations": { status: 201, body: created },
      [`POST /api/rooms/${created.id}/attachments`]: { status: 201, body: file },
      [`PATCH /api/conversations/${created.id}`]: { status: 200, body: titled },
      ...opened(titled),
      [`POST /api/rooms/${created.id}/messages`]: { status: 201, body: message(1, "Read this plan") },
    },
    "/conversations",
  );
  fireEvent.change(await screen.findByLabelText("Attach files"), {
    target: { files: [new File(["# Plan"], "Plan.md", { type: "text/markdown" })] },
  });
  const chips = await screen.findByRole("list", { name: "Attachments" });
  await waitFor(() => expect(within(chips).getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Read this plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Read this plan" })).toBeVisible();
  expect(api.requests.filter((request) => request === "POST /api/conversations")).toHaveLength(1);
  expect(api.bodies).toContainEqual({ title: "Read this plan" });
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${created.id}/messages`));
  expect(api.bodies).toContainEqual(expect.objectContaining({ text: "Read this plan", attachments: [file.id] }));
});

// fails if: a run of a conversation that failed reads as a nameless agent, or has no Try again for its owner
it("a reply that failed says Metis couldn't respond, with Try again", async () => {
  const failedRun = run(2, "failed", 1);
  const failed = { ...failedRun, payload: { ...failedRun.payload, requestedBy: USER.id } };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Question"), failed]),
      [`/api/rooms/${NEWER.id}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    `/conversations/${NEWER.id}`,
  );
  const line = await screen.findByRole("status", { name: "Metis needs attention" });
  expect(line).toHaveTextContent(/^Metis couldn't respondTry againDismiss$/);
});

it("Work keeps the personal chat out while its release gate is off", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "false");
  const { api } = renderApp({ ...base, "/api/rooms": ROOMS });
  const navigation = await sidebar();
  await within(navigation).findByRole("link", { name: "Design team" });
  expect(api.requests).not.toContain("GET /api/conversations");
  expect(within(navigation).queryByRole("list", { name: "Conversations" })).toBeNull();
  expect(within(navigation).queryByRole("link", { name: "New conversation" })).toBeNull();
});

it.each(["/", "/conversations"])("with the chat on, %s opens its home without reading a Room", async (path) => {
  const { api, live } = renderApp({ ...base, "/api/rooms": ROOMS }, path);
  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(within(await sidebar()).getByRole("link", { name: "New conversation" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(api.requests.filter((request) => request.startsWith("GET /api/rooms/"))).toEqual([]);
  expect(live.opened).toHaveLength(0);
});

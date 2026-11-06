import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

// fails if: the staged conversation screen changes Work's entry before the chat is opened to everyone (#921)
it("with the chat off Work keeps its Room entry and reads no personal history", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "false");
  const { api } = renderApp({ ...base, "/api/rooms": ROOMS });
  await within(await sidebar()).findByRole("link", { name: "Product launch" });
  expect(screen.getByRole("heading", { level: 2, name: "Choose a Room" })).toBeVisible();
  expect(api.requests).not.toContain("GET /api/conversations");
  expect(within(await sidebar()).queryByRole("link", { name: "New conversation" })).toBeNull();
});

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
  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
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

// fails if: a completed run in the history hides what waits for the current run
it("what waits for a new run stays queued when an earlier run has completed", async () => {
  const next = {
    ...run(5, "working", 4),
    payload: { ...run(5, "working", 4).payload, runId: THIRD.id.replace("room_", "run_") },
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [
        message(1, "First"),
        run(2, "done", 1),
        reply(3, "First answer"),
        message(4, "Next question"),
        next,
        message(6, "One more point"),
      ]),
    },
    `/conversations/${NEWER.id}`,
  );

  expect(within(await articleOf("One more point")).getByText("Queued")).toBeVisible();
  expect(within(await articleOf("Next question")).queryByText("Queued")).toBeNull();
});

// fails if: a cancelled approval is drawn as a conversation line or creates a day without a message
it("a cancelled approval adds neither a conversation line nor a new day", async () => {
  const cancelled = {
    seq: 4,
    eventId: eventId(4),
    type: "approval.cancelled",
    author: { type: "system" },
    payload: { approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1", runId: RUN, stoppedBy: USER.id },
    createdAt: "2026-10-06T10:00:00.000Z",
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Question"), run(2, "working", 1), message(3, "Still waiting"), cancelled]),
    },
    `/conversations/${NEWER.id}`,
  );

  expect(within(await articleOf("Still waiting")).getByText("Queued")).toBeVisible();
  expect(within(screen.getByRole("log", { name: "Conversation" })).getAllByRole("article")).toHaveLength(2);
  expect(within(screen.getByRole("log", { name: "Conversation" })).getAllByRole("separator")).toHaveLength(1);
});

// fails if: a membership event after a pending message takes its Queued sign
it("a newer membership line leaves Queued on the last message", async () => {
  const joined = {
    seq: 4,
    eventId: eventId(4),
    type: "member.added",
    author: { type: "user", id: USER.id },
    payload: { userId: USER.id, name: USER.name },
    createdAt: at,
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Question"), run(2, "working", 1), message(3, "Waiting message"), joined]),
    },
    `/conversations/${NEWER.id}`,
  );

  expect(within(await articleOf("Waiting message")).getByText("Queued")).toBeVisible();
  expect(screen.queryByText("Ada Lovelace joined")).toBeNull();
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

// fails if (review of #801): a message sent while the conversation is being created is lost in silence, either one, or
// they go out of order
it("what is sent while the home creates the conversation goes after the first, in order", async () => {
  const created = { id: THIRD.id, title: "alpha", createdAt: at };
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      ...base,
      "POST /api/conversations": creating.promise,
      ...opened(created),
      [`POST /api/rooms/${created.id}/messages`]: [
        { status: 201, body: message(1, "alpha") },
        { status: 201, body: message(2, "beta") },
      ],
    },
    "/conversations",
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  for (const text of ["alpha", "beta"]) {
    fireEvent.change(composer, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(composer).toHaveValue(""));
  }
  await act(async () => creating.resolve({ status: 201, body: created }));

  await waitFor(() =>
    expect(
      api.bodies.flatMap((body) => (body && typeof body === "object" && "text" in body ? [body.text] : [])),
    ).toEqual(["alpha", "beta"]),
  );
  expect(api.requests.filter((request) => request === "POST /api/conversations")).toHaveLength(1);
  expect(await screen.findByRole("heading", { level: 1, name: "alpha" })).toBeVisible();
});

// fails if: leaving before the new conversation opens sends its first message to the next conversation instead
it("the first message waits for its own conversation when another one opens first", async () => {
  const created = { ...THIRD, title: "Keep this with the new conversation" };
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp({
    ...base,
    ...opened(OLDER),
    "POST /api/conversations": { status: 201, body: created },
    [`/api/conversations/${created.id}`]: [held.promise, { status: 200, body: { ...created, lastSeq: 0 } }],
    [`/api/rooms/${created.id}/events`]: [held.promise, { status: 200, body: { events: [], lastSeq: 0 } }],
    [`POST /api/rooms/${created.id}/messages`]: {
      status: 201,
      body: message(1, "Keep this with the new conversation"),
    },
    [`POST /api/rooms/${OLDER.id}/messages`]: { status: 201, body: message(1, "Keep this with the new conversation") },
  });
  try {
    fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), {
      target: { value: "Keep this with the new conversation" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.requests).toContain(`GET /api/conversations/${created.id}`));
    fireEvent.click(within(await sidebar()).getByRole("link", { name: "Older question" }));
    await screen.findByRole("textbox", { name: "Message" });
    expect(
      within(screen.getByRole("log", { name: "Conversation" })).queryByText("Keep this with the new conversation"),
    ).toBeNull();
    expect(api.requests).not.toContain(`POST /api/rooms/${OLDER.id}/messages`);

    fireEvent.click(within(await sidebar()).getByRole("link", { name: "Keep this with the new conversation" }));
    await waitFor(() =>
      expect(api.requests.filter((request) => request === `POST /api/rooms/${created.id}/messages`)).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("log", { name: "Conversation" })).getByText("Keep this with the new conversation"),
      ).toBeVisible(),
    );
  } finally {
    await act(async () => held.resolve({ status: 500, body: {} }));
  }
});

// fails if (review of #801): a failure to create loses a message sent while waiting for it
it("a conversation that could not be created gives back everything sent while waiting", async () => {
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({ ...base, "POST /api/conversations": creating.promise }, "/conversations");
  const composer = await screen.findByRole("textbox", { name: "Message" });
  for (const text of ["alpha", "beta"]) {
    fireEvent.change(composer, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(composer).toHaveValue(""));
  }
  await act(async () => creating.resolve({ status: 500, body: {} }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the conversation. Try again.");
  expect(composer).toHaveValue("alpha\n\nbeta");
});

// fails if: a Room's address typed for the person's own conversation shows it as a Room, or a Room is asked about it
it("the address of a Room typed for a conversation of the person's goes to the conversation", async () => {
  const asRoom = {
    status: 200,
    body: {
      ...NEWER,
      name: NEWER.title,
      title: undefined,
      members: [{ userId: USER.id, name: USER.name, role: "member" }],
      lastSeq: 0,
    },
  };
  renderApp({ ...base, [`/api/rooms/${NEWER.id}`]: asRoom, ...opened(NEWER) }, `/rooms/${NEWER.id}`);

  expect(await screen.findByRole("heading", { level: 1, name: "Plan the launch" })).toBeVisible();
  await waitFor(() => expect(window.location.pathname).toBe(`/conversations/${NEWER.id}`));
  expect(screen.queryByRole("button", { description: "Open Room details" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("placeholder", "Ask Metis…");
});

// fails if: a Room with one plain member is taken for a conversation, or its reading stops at the question
it("a Room that only looks like a conversation stays a Room", async () => {
  const lone = {
    status: 200,
    body: { ...ROOM_A, members: [{ userId: USER.id, name: USER.name, role: "member" }], lastSeq: 0 },
  };
  renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: lone,
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
      [`/api/conversations/${ROOM_A.id}`]: { status: 404, body: { code: "not_found", title: "Not found" } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("button", { description: "Open Room details" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`);
});

// fails if (review of #801): a failure to create drops what was sent because the person is already writing something else
it("a conversation that could not be created gives the message back ahead of what the person is writing", async () => {
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({ ...base, "POST /api/conversations": creating.promise }, "/conversations");
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "alpha" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(composer).toHaveValue(""));
  fireEvent.change(composer, { target: { value: "still writing" } });
  await act(async () => creating.resolve({ status: 500, body: {} }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the conversation. Try again.");
  expect(composer).toHaveValue("alpha\n\nstill writing");
});

const signedOut = () => screen.findByRole("button", { name: "Sign in with Google" });
const EXPIRED = { status: 401, body: {} };

// fails if: the history reads as loading, empty or filled when it is not
it("the history says when it is empty, only then, and shows no error", async () => {
  renderApp({ ...base, "/api/conversations": { status: 200, body: { conversations: [] } } });
  const navigation = await sidebar();
  expect(await within(navigation).findByText("No conversations yet")).toBeVisible();
  expect(within(navigation).queryByRole("alert")).toBeNull();
  expect(within(navigation).queryByRole("button", { name: "Show more conversations" })).toBeNull();
});

it("while the history loads it shows neither empty nor error, then its conversations, with one selected", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({ ...base, ...opened(NEWER), "/api/conversations": held.promise }, `/conversations/${NEWER.id}`);
  const navigation = await sidebar();
  expect(within(navigation).queryByText("No conversations yet")).toBeNull();
  await act(async () => held.resolve(LISTED));
  expect(await within(navigation).findByRole("link", { name: "Older question" })).not.toHaveAttribute("aria-current");
  expect(within(navigation).getByRole("link", { name: "Plan the launch" })).toHaveAttribute("aria-current", "page");
  expect(within(navigation).queryByText("No conversations yet")).toBeNull();
});

// fails if: an error stays after the reading that fixed it
it("Try again takes the error away", async () => {
  renderApp({ ...base, "/api/conversations": [{ status: 500, body: {} }, LISTED] });
  const navigation = await sidebar();
  await within(navigation).findByText("Agora couldn't load this.");
  fireEvent.click(within(navigation).getByRole("button", { name: "Try again" }));
  await within(navigation).findByRole("link", { name: "Older question" });
  expect(within(navigation).queryByText("Agora couldn't load this.")).toBeNull();
});

it("a session that ended while reading the history signs out", async () => {
  renderApp({ ...base, "/api/conversations": EXPIRED });
  expect(await signedOut()).toBeVisible();
});

// fails if: a failed page is added to the list, keeps Show more away for good, or reads an older page twice
it("Show more says when it failed, tries again and adds only what the list does not have", async () => {
  const { api } = renderApp({
    ...base,
    "/api/conversations": { status: 200, body: { conversations: [NEWER], next: NEWER.id } },
    [`/api/conversations?before=${NEWER.id}`]: [
      { status: 500, body: {} },
      { status: 200, body: { conversations: [NEWER, OLDER] } },
    ],
  });
  const navigation = await sidebar();
  fireEvent.click(await within(navigation).findByRole("button", { name: "Show more conversations" }));
  await within(navigation).findByText("Agora couldn't load this.");
  expect(within(navigation).queryByRole("button", { name: "Show more conversations" })).toBeNull();
  fireEvent.click(within(navigation).getByRole("button", { name: "Try again" }));
  await within(navigation).findByRole("link", { name: "Older question" });
  expect(within(navigation).queryByText("Agora couldn't load this.")).toBeNull();
  expect(
    within(within(navigation).getByRole("list", { name: "Conversations" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Plan the launch", "Older question"]);
  expect(api.requests.filter((request) => request.includes("before="))).toHaveLength(2);
});

it("Show more is held while its page is on its way, and signs out when the session ended", async () => {
  const page = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({
    ...base,
    "/api/conversations": { status: 200, body: { conversations: [NEWER], next: NEWER.id } },
    [`/api/conversations?before=${NEWER.id}`]: page.promise,
  });
  const navigation = await sidebar();
  const more = await within(navigation).findByRole("button", { name: "Show more conversations" });
  fireEvent.click(more);
  await waitFor(() => expect(more).toBeDisabled());
  await act(async () => page.resolve(EXPIRED));
  expect(await signedOut()).toBeVisible();
});

// fails if: a conversation the list asked for before it existed goes away with the answer, or shows twice
it("a conversation started while the history is read stays first when the list arrives", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const created = { id: THIRD.id, title: "Started now", createdAt: at };
  renderApp(
    {
      ...base,
      "/api/conversations": held.promise,
      "POST /api/conversations": { status: 201, body: created },
      ...opened(created),
      [`POST /api/rooms/${created.id}/messages`]: { status: 201, body: message(1, "Started now") },
    },
    "/conversations",
  );
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "Started now" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { level: 1, name: "Started now" });
  await act(async () => held.resolve({ status: 200, body: { conversations: [created, NEWER] } }));
  const navigation = await sidebar();
  await within(navigation).findByRole("link", { name: "Plan the launch" });
  expect(
    within(within(navigation).getByRole("list", { name: "Conversations" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Started now", "Plan the launch"]);
});

// fails if: rename and delete keep what the tab started out of date when the list is read again
it("what was started here is read back with its new title, and not at all once deleted", async () => {
  const created = { id: THIRD.id, title: "Started", createdAt: at };
  const stale = { status: 200, body: { conversations: [OLDER] } };
  renderApp(
    {
      ...base,
      "/api/conversations": [LISTED, stale, stale],
      "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
      "/api/agents/models": { status: 200, body: { models: [] } },
      "POST /api/conversations": { status: 201, body: created },
      ...opened(created),
      [`POST /api/rooms/${created.id}/messages`]: { status: 201, body: message(1, "Started") },
      [`PATCH /api/conversations/${created.id}`]: { status: 200, body: { ...created, title: "Renamed" } },
      [`DELETE /api/conversations/${created.id}`]: { status: 204, body: null },
    },
    "/conversations",
  );
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "Started" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { level: 1, name: "Started" });
  fireEvent.click(within(await openMenuOf("Started")).getByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), { target: { value: "Renamed" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await screen.findByRole("heading", { level: 1, name: "Renamed" });

  await openSidebarArea("Library");
  await screen.findByRole("searchbox", { name: "Search agents" });
  await openSidebarArea("Work");
  let listed = await within(await sidebar()).findByRole("list", { name: "Conversations" });
  await within(listed).findByRole("link", { name: "Older question" });
  expect(
    within(listed)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Renamed", "Older question"]);

  fireEvent.click(within(await openMenuOf("Renamed")).getByRole("menuitem", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await waitFor(async () => expect(within(await sidebar()).queryByRole("link", { name: "Renamed" })).toBeNull());
  await openSidebarArea("Library");
  await screen.findByRole("searchbox", { name: "Search agents" });
  await openSidebarArea("Work");
  listed = await within(await sidebar()).findByRole("list", { name: "Conversations" });
  await waitFor(() => expect(within(listed).queryByRole("link", { name: "Plan the launch" })).toBeNull());
  expect(
    within(listed)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Older question"]);
});

// fails if: the API's refusal of a title is replaced, or a session that ended leaves the dialog open
it("Rename shows the API's refusal, and signs out when the session ended", async () => {
  const refusal = {
    status: 400,
    body: { type: "about:blank", title: "No", status: 400, code: "validation_failed", detail: "Not that title." },
  };
  renderApp({ ...base, [`PATCH /api/conversations/${NEWER.id}`]: [refusal, EXPIRED] });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), { target: { value: "Better" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Not that title.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await signedOut()).toBeVisible();
});

// fails if: the dialog of a title has not its own words, limit or counter
it("Rename counts up to the contract's limit, in the words of a title", async () => {
  renderApp(base);
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  const title = within(dialog).getByRole("textbox", { name: "Title" });
  expect(title).toHaveAttribute("placeholder", "e.g. Launch notes");
  expect(within(dialog).getByText("Up to 80 characters.")).toBeVisible();
  fireEvent.change(title, { target: { value: "x".repeat(70) } });
  expect(within(dialog).getByText("Up to 80 characters. (70/80)")).toBeVisible();
  fireEvent.change(title, { target: { value: "x".repeat(81) } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByText("Use at most 80 characters for the title. (81/80)")).toBeVisible();
});

// fails if: a failure of Delete closes the dialog as if it were done, keeps the conversation out, or Cancel does nothing
it("Delete keeps the dialog and the conversation on a failure, and Cancel leaves it", async () => {
  renderApp({
    ...base,
    [`DELETE /api/conversations/${NEWER.id}`]: [
      { status: 500, body: {} },
      { status: 500, body: {} },
    ],
  });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Plan the launch?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't delete the conversation. Try again.");
  expect(document.querySelector(`a[href$="${NEWER.id}"]`)).not.toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Delete" }));
  const again = await screen.findByRole("alertdialog");
  expect(within(again).queryByRole("alert")).toBeNull();
});

// fails if: Delete is not held while on its way
it("Delete says it is on its way and cannot be sent twice", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp({ ...base, [`DELETE /api/conversations/${NEWER.id}`]: held.promise });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(await within(dialog).findByText("Deleting the conversation…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Deleting…" })).toBeDisabled();
  await act(async () => held.resolve({ status: 204, body: null }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.requests.filter((request) => request.startsWith("DELETE"))).toHaveLength(1);
});

// fails if: one already gone stays in the list, or a session that ended stays on the page
it.each([
  [{ status: 404, body: {} }, false],
  [EXPIRED, true],
])("Delete answered %j", async (reply, out) => {
  renderApp({ ...base, [`DELETE /api/conversations/${NEWER.id}`]: reply });
  fireEvent.click(within(await openMenuOf("Plan the launch")).getByRole("menuitem", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  if (out) expect(await signedOut()).toBeVisible();
  else await waitFor(() => expect(sidebarNow().querySelector(`a[href$="${NEWER.id}"]`)).toBeNull());
});

// fails if: a conversation with no title shows nothing where its name goes
it("a conversation without a title reads as New conversation, in the history and in its header", async () => {
  const untitled = { ...NEWER, title: null };
  renderApp(
    {
      ...base,
      "/api/conversations": { status: 200, body: { conversations: [untitled] } },
      [`/api/conversations/${NEWER.id}`]: { status: 200, body: { ...untitled, lastSeq: 0 } },
      [`/api/rooms/${NEWER.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/conversations/${NEWER.id}`,
  );
  expect(await screen.findByRole("heading", { level: 1, name: "New conversation" })).toBeVisible();
  expect(await within(await sidebar()).findByRole("button", { name: "Actions for New conversation" })).toBeVisible();
});

// fails if: a conversation outside the first page of the history has no title in its header
it("a conversation not in the list reads its own title", async () => {
  const far = { ...THIRD, title: "Far back" };
  renderApp({ ...base, ...opened(far) }, `/conversations/${far.id}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Far back" })).toBeVisible();
});

// fails if: a conversation empty at its start shows the start of a Room, with its actions
it("an empty conversation says only its owner reads it, and nothing of a Room", async () => {
  renderApp({ ...base, ...opened(NEWER) }, `/conversations/${NEWER.id}`);
  expect(await screen.findByRole("heading", { level: 2, name: "Ask Metis anything" })).toBeVisible();
  expect(screen.getByText("Only you can read this conversation.")).toBeVisible();
  expect(screen.queryByText(/This is the start of/)).toBeNull();
});

// fails if: opening a personal conversation leaves keyboard input outside its composer
it("opening a personal conversation focuses its composer", async () => {
  renderApp({ ...base, ...opened(NEWER) }, `/conversations/${NEWER.id}`);
  const composer = await screen.findByRole("textbox", { name: "Message" });
  expect(document.activeElement).toBe(composer);
});

// fails if: while a conversation is read, its place shows a Room's name, composer text or its details
it("while a conversation is read, its title, the box asking Metis and no details hold the place", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { container } = renderApp(
    {
      ...base,
      [`/api/conversations/${NEWER.id}`]: held.promise,
      [`/api/rooms/${NEWER.id}/events`]: held.promise,
    },
    `/conversations/${NEWER.id}`,
  );
  await within(await sidebar()).findByRole("link", { name: "Plan the launch" });
  const shell = container.querySelector("main [inert]");
  await waitFor(() => expect(shell?.querySelector("h1")).toHaveTextContent("Plan the launch"));
  expect(shell).toHaveTextContent("Ask Metis…");
  expect(shell?.querySelector('[data-slot="composer"]')).not.toBeNull();
  expect(shell?.querySelector('[title="Open Room details"]')).toBeNull();
  await act(async () => held.resolve({ status: 500, body: {} }));
});

// fails if: an unavailable title is replaced with invented text while the conversation opens
it.each(["untitled", "outside the history"])("a conversation %s holds an empty title while it opens", async (kind) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { container } = renderApp(
    {
      ...base,
      "/api/conversations": {
        status: 200,
        body: { conversations: kind === "untitled" ? [{ ...NEWER, title: null }] : [] },
      },
      [`/api/conversations/${NEWER.id}`]: held.promise,
      [`/api/rooms/${NEWER.id}/events`]: held.promise,
    },
    `/conversations/${NEWER.id}`,
  );
  try {
    await waitFor(() => expect(container.querySelector("main [inert] h1")).not.toBeNull());
    expect(container.querySelector("main [inert] h1")).toHaveTextContent(/^$/);
  } finally {
    await act(async () => held.resolve({ status: 500, body: {} }));
  }
});

// fails if: a failed reading has no way back from the history, or the same click reads nothing
it("a conversation that could not be read says so, and its link in the history reads it again", async () => {
  const { api } = renderApp(
    {
      ...base,
      [`/api/conversations/${NEWER.id}`]: [
        { status: 500, body: {} },
        { status: 200, body: { ...NEWER, lastSeq: 0 } },
      ],
      [`/api/rooms/${NEWER.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/conversations/${NEWER.id}`,
  );
  expect(await within(await screen.findByRole("main")).findByText("Agora couldn't load this.")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Conversation not found" })).toBeNull();
  fireEvent.click(await within(await sidebar()).findByRole("link", { name: "Plan the launch" }));
  expect(await screen.findByRole("heading", { level: 2, name: "Ask Metis anything" })).toBeVisible();
  expect(api.requests.filter((request) => request === `GET /api/conversations/${NEWER.id}`)).toHaveLength(2);
});

// fails if: opening the already loaded conversation starts another read and discards its draft
it("choosing an already loaded conversation keeps its reading and draft", async () => {
  const { api } = renderApp({ ...base, ...opened(NEWER) }, `/conversations/${NEWER.id}`);
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Still writing" } });
  fireEvent.click(within(await sidebar()).getByRole("link", { name: "Plan the launch" }));
  expect(api.requests.filter((request) => request === `GET /api/conversations/${NEWER.id}`)).toHaveLength(1);
  expect(composer).toHaveValue("Still writing");
});

// fails if: choosing a different conversation retries the one that failed before leaving it
it("choosing another conversation does not retry the failed one", async () => {
  const { api } = renderApp(
    {
      ...base,
      ...opened(OLDER),
      [`/api/conversations/${NEWER.id}`]: { status: 500, body: {} },
      [`/api/rooms/${NEWER.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/conversations/${NEWER.id}`,
  );
  await within(await screen.findByRole("main")).findByText("Agora couldn't load this.");
  fireEvent.click(within(await sidebar()).getByRole("link", { name: "Older question" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Older question" })).toBeVisible();
  expect(api.requests.filter((request) => request === `GET /api/conversations/${NEWER.id}`)).toHaveLength(1);
});

// fails if: the stream of a conversation ending leaves it on screen as if it were still there
it.each(["not_a_member", "suspended"])("a stream that ends as %s leaves Conversation not found", async (reason) => {
  const { live } = renderApp({ ...base, ...opened(NEWER, [message(1, "Secret")]) }, `/conversations/${NEWER.id}`);
  await screen.findByText("Secret");
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  act(() => live.latest().emit("ready", { rooms: [] }));
  act(() => live.latest().emit("room.ended", { roomId: NEWER.id, reason }));
  expect(await screen.findByRole("heading", { name: "Conversation not found" })).toBeVisible();
  expect(screen.queryByText("Secret")).toBeNull();
});

// fails if: reading a personal conversation replaces the remembered shared Room during staged activation
it("a personal conversation does not replace the remembered Room", async () => {
  const key = `agora:last-room:${SIGNED_IN.body.workspace.id}:${USER.id}`;
  localStorage.setItem(key, ROOM_A.id);
  renderApp({ ...base, ...opened(NEWER) }, `/conversations/${NEWER.id}`);
  await screen.findByRole("textbox", { name: "Message" });
  expect(localStorage.getItem(key)).toBe("room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1");
});

// fails if: enabling the personal history also disconnects the shared Room's reading marks
it("with the personal history available a shared Room still clears its mention and marks its reading", async () => {
  const { api } = renderApp(
    {
      ...base,
      "/api/rooms": { status: 200, body: { rooms: [{ ...ROOM_A, mentioned: true }] } },
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: { events: [message(1, "A shared question")], lastSeq: 1 },
      },
      [`POST /api/rooms/${ROOM_A.id}/read`]: { status: 204, body: null },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByText("A shared question");
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM_A.id}/read`));
  expect(api.bodies).toContainEqual({ seq: 1 });
  expect(await within(await sidebar()).findByRole("link", { name: "Product launch" })).toBeVisible();
  expect(within(await sidebar()).queryByRole("img", { name: "Mentioned" })).toBeNull();
});

// fails if: the personal history prevents a shared Room's live archive from removing it from the Rooms list
it("with the personal history available a shared Room still leaves the sidebar when archived", async () => {
  const detail = roomDetail(ROOM_A);
  const { live } = renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: [detail, { status: 200, body: { ...detail.body, archived: true } }],
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await within(await sidebar()).findByRole("link", { name: "Product launch" });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  act(() =>
    live.latest().emit(
      "room.event",
      {
        roomId: ROOM_A.id,
        event: {
          seq: 1,
          eventId: eventId(1),
          type: "room.archived",
          author: { type: "user", id: USER.id },
          payload: {},
          createdAt: at,
        },
      },
      "1",
    ),
  );
  expect(await screen.findByRole("region", { name: "Archived" })).toBeVisible();
  await waitFor(() => expect(within(sidebarNow()).queryByRole("link", { name: "Product launch" })).toBeNull());
  expect(within(await sidebar()).getByRole("list", { name: "Conversations" })).toBeVisible();
});

// fails if: a Room's marks of reading reach a conversation, which has no mention to clear
it("reading a conversation tells the API nothing, unlike a Room", async () => {
  const { api } = renderApp({ ...base, ...opened(NEWER, [message(1, "Hello")]) }, `/conversations/${NEWER.id}`);
  await screen.findByText("Hello");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1_200)));
  expect(api.requests.filter((request) => request.endsWith("/read"))).toEqual([]);
});

// fails if: a Room is asked about being a conversation when its shape already says no, or a conversation's first
// message is not the one the home wrote
it.each([
  [
    "several members",
    {
      members: [
        { userId: USER.id, name: USER.name, role: "member" },
        { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea", role: "member" },
      ],
    },
  ],
  [
    "another person alone",
    { members: [{ userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea", role: "member" }] },
  ],
  ["an admin", { members: [{ userId: USER.id, name: USER.name, role: "admin" }] }],
  [
    "an agent",
    {
      members: [{ userId: USER.id, name: USER.name, role: "member" }],
      agents: [{ agentId: METIS, name: "Atlas", archived: false }],
    },
  ],
  ["a right to rename", { members: [{ userId: USER.id, name: USER.name, role: "member" }], canRename: true }],
  [
    "a right to manage members",
    { members: [{ userId: USER.id, name: USER.name, role: "member" }], canManageMembers: true },
  ],
  ["being archived", { members: [{ userId: USER.id, name: USER.name, role: "member" }], archived: true }],
])("a Room with %s never reads as a conversation", async (_case, shape) => {
  const { api } = renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: { status: 200, body: { ...ROOM_A, lastSeq: 0, ...shape } },
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: ROOM_A.name });
  expect(api.requests).not.toContain(`GET /api/conversations/${ROOM_A.id}`);
});

// fails if: the waiting sign reaches a Room, an agent's reply, or a message some run already answers
it("in a Room, a message after the one a run works on has no sign of waiting", async () => {
  const room = {
    ...ROOM_A,
    members: [{ userId: USER.id, name: USER.name, role: "admin" }],
    canRename: true,
    lastSeq: 3,
  };
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: { status: 200, body: room },
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: { events: [old(1, "First"), run(2, "working", 1), old(3, "Later")], lastSeq: 3 },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(within(await articleOf("Later")).queryByText("Queued")).toBeNull();
});

it("an agent's reply after the last answered message does not wait, and neither does anything without a run going", async () => {
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  const { live } = renderApp(
    {
      ...base,
      ...opened(NEWER, [old(1, "First"), run(2, "working", 1), { ...reply(3, "Early reply"), createdAt: at }]),
    },
    `/conversations/${NEWER.id}`,
  );
  expect(within(await articleOf("Early reply")).queryByText("Queued")).toBeNull();
  expect(within(await articleOf("First")).queryByText("Queued")).toBeNull();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  cleanup();

  renderApp(
    { ...base, ...opened(NEWER, [old(1, "First"), run(2, "done", 1), old(3, "After the end")]) },
    `/conversations/${NEWER.id}`,
  );
  expect(within(await articleOf("After the end")).queryByText("Queued")).toBeNull();
});

it("a queued run counts as a run going: what comes after it waits", async () => {
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  renderApp(
    { ...base, ...opened(NEWER, [old(1, "First"), run(2, "queued", 1), old(3, "Second")]) },
    `/conversations/${NEWER.id}`,
  );
  expect(within(await articleOf("Second")).getByText("Queued")).toBeVisible();
  expect(within(await articleOf("First")).getByRole("button", { name: "Remove from queue" })).toBeVisible();
});

it("a run awaiting approval counts as a run going", async () => {
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  renderApp(
    { ...base, ...opened(NEWER, [old(1, "First"), run(2, "awaiting_approval", 1), old(3, "Second")]) },
    `/conversations/${NEWER.id}`,
  );
  expect(within(await articleOf("Second")).getByText("Queued")).toBeVisible();
});

// fails if: a Room calls an unknown agent Metis, or leaves its working line without a name
it("a Room names an unknown working agent Agent", async () => {
  renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: { status: 200, body: { ...roomDetail(ROOM_A).body, agents: [] } },
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: { events: [message(1, "Question"), run(2, "working", 1)], lastSeq: 2 },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  const working = await screen.findByRole("status", { name: "Agents working" });
  expect(within(working).getByText("Agent")).toBeVisible();
});

// fails if: joining a Room loses its identity when Work adds it to the sidebar
it("joining a Room adds its name and address to the sidebar", async () => {
  const joined = {
    seq: 1,
    eventId: eventId(1),
    type: "member.added",
    author: { type: "user", id: USER.id },
    payload: { userId: USER.id, name: USER.name },
    createdAt: at,
  };
  renderApp(
    {
      ...base,
      [`/api/rooms/${ROOM_A.id}`]: { status: 200, body: { ...ROOM_A, members: [] } },
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
      [`POST /api/rooms/${ROOM_A.id}/join`]: { status: 201, body: joined },
    },
    `/rooms/${ROOM_A.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Join Room" }));
  const link = await within(await sidebar()).findByRole("link", { name: "Product launch" });
  expect(link).toHaveAttribute("href", "/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1");
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
});

// fails if: the history reads in Library or Manage, where it does not show
it("the history is read in Work only", async () => {
  const { api } = renderApp(
    {
      ...base,
      "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
      "/api/agents/models": { status: 200, body: { models: [] } },
      "/api/members": { status: 200, body: { members: [], invites: [] } },
    },
    "/library/agents",
  );
  await screen.findByRole("searchbox", { name: "Search agents" });
  expect(api.requests).not.toContain("GET /api/conversations");
});

// fails if: Manage reads the person's private history even though it does not show it
it("Manage does not read the personal conversation history", async () => {
  const { api } = renderApp(
    { ...base, "/api/members": { status: 200, body: { members: [], invites: [] } } },
    "/manage/people",
  );
  await screen.findByRole("heading", { level: 1, name: "People" });
  expect(api.requests).not.toContain("GET /api/conversations");
});

// fails if: the sources of a Metis reply speak of a Room's members, or offer a Room's details
it("the sources of a reply speak of what the person reads, under the conversation's title, with no way to a Room's details", async () => {
  const CITED = {
    documentId: "doc-1",
    dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1",
    number: 1,
    sourceKind: "notion",
    title: "Roadmap",
    snippet: "A passage.",
    sourceUrl: "https://www.notion.so/roadmap-1",
  };
  const cited = {
    ...reply(2, "See this. :cite[1]"),
    payload: { replyToSeq: 1, text: "See this. :cite[1]", citations: [CITED] },
  };
  renderApp(
    {
      ...base,
      ...opened(NEWER, [message(1, "Question"), cited]),
      [`/api/rooms/${NEWER.id}/citations?seqs=2`]: { status: 200, body: { citations: [] } },
    },
    `/conversations/${NEWER.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "1 source" }));
  const panel = await screen.findByRole("complementary");
  expect(panel).toHaveTextContent("Metis answers only from what you can read.");
  expect(panel).not.toHaveTextContent("member of the Room");
  expect(panel).toHaveTextContent("Plan the launch ·");
  // A conversation has no details for the panel to go back to.
  expect(within(panel).queryByRole("button", { name: /Room details/ })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Close Sources" }));
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

// fails if: a Room's composer starts asking Metis, or its start stops being a Room's
it("a Room keeps its own words: the composer names it, its start names it, with no word of Metis", async () => {
  renderApp(
    {
      ...base,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveAttribute(
    "placeholder",
    `Message ${ROOM_A.name}…`,
  );
  expect(await screen.findByRole("heading", { name: `This is the start of ${ROOM_A.name}` })).toBeVisible();
  expect(screen.queryByText("Ask Metis anything")).toBeNull();
  expect(screen.getByRole("button", { description: "Open Room details" })).toBeVisible();
});

// fails if (ADR-0097): an agent's reply or a line of the log, being the last event, takes the sign from the person's message
it("what waits keeps its sign when a reply comes after it, with a run still going", async () => {
  const old = (seq: number, text: string) => ({ ...message(seq, text), createdAt: "2026-10-05T10:00:00.000Z" });
  renderApp(
    { ...base, ...opened(NEWER, [old(1, "First"), run(2, "working", 1), old(3, "Second"), reply(4, "A reply")]) },
    `/conversations/${NEWER.id}`,
  );
  await articleOf("A reply");
  expect(within(await articleOf("Second")).getByText("Queued")).toBeVisible();
});

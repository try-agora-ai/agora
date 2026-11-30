import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ConversationHome } from "./conversation-home.tsx";

// ADR-0086, #801: what acts on the conversation before the first message: a file and "Write with AI".

const USER = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const CREATED = { id: ID, title: null, createdAt: "2026-10-05T10:00:00.000Z", agentId: null };
const FILE = { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1", name: "Plan.md", kind: "md", sizeBytes: 6 };
const UPLOAD = `POST /api/rooms/${ID}/attachments`;
const REWRITE = `POST /api/rooms/${ID}/draft-rewrites`;
const NEW = "POST /api/conversations";
const refused = {
  status: 400,
  body: { type: "about:blank", title: "No", status: 400, code: "validation_failed", detail: "Not this file." },
};

// jsdom has no ResizeObserver; the menu of "Write with AI" measures with one.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function home(routes: Parameters<typeof fakeApiFetch>[0], agent?: { id: string; name: string }) {
  const api = fakeApiFetch(routes);
  const onSignedOut = vi.fn();
  const onStarted = vi.fn();
  const { unmount } = render(
    <ConversationHome
      client={createApiClient({ fetch: api.fetch, progressFetch: api.progressFetch })}
      user={USER}
      failureText={(failure) => `Failed (${failure}).`}
      onSignedOut={onSignedOut}
      onStarted={onStarted}
      firstAgent={<p>first agent offer</p>}
      agent={agent}
    />,
  );
  return { api, onSignedOut, onStarted, unmount };
}
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = () => fireEvent.click(screen.getByRole("button", { name: "Send message" }));
const attach = () =>
  fireEvent.change(screen.getByLabelText("Attach files"), { target: { files: [new File(["# Plan"], "Plan.md")] } });
async function rewrite() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Write with AI" }), { button: 0, ctrlKey: false });
  fireEvent.click((await screen.findAllByRole("menuitem"))[0] ?? document.body);
}

it("welcomes by the first name, offers the four questions and the first agent, without Rooms' typing row", () => {
  home({});
  expect(screen.getByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(
    within(screen.getByRole("list", { name: "Suggested questions" }))
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "Explain how Rooms and agents work together",
    "What can I do with Collections and Skills?",
    "Help me write a clear brief for my team",
    "Help me plan an agent for a task I keep repeating",
  ]);
  expect(screen.getByText("first agent offer")).toBeVisible();
  expect(box()).toHaveFocus();
  expect(box()).toHaveAttribute("placeholder", "Ask Metis…");
  expect(document.querySelector('[data-slot="typing"]')).toBeNull();
});

// fails if: a person whose session ended is told to try again, instead of leaving
it("a session that ended while creating signs out and gives nothing back", async () => {
  const { onSignedOut, onStarted } = home({ [NEW]: { status: 401, body: {} } });
  write("Hello");
  send();
  await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onStarted).not.toHaveBeenCalled();
});

// fails if: a failure keeps a dead conversation, and the next try never creates one
it("after a failure to create, the next send creates the conversation", async () => {
  const { api, onStarted, onSignedOut } = home({
    [NEW]: [
      { status: 500, body: {} },
      { status: 201, body: CREATED },
    ],
  });
  write("Hello");
  send();
  await screen.findByRole("alert");
  expect(onSignedOut).not.toHaveBeenCalled();
  send();
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(api.requests.filter((call) => call === NEW)).toHaveLength(2);
  expect(onStarted).toHaveBeenCalledWith(CREATED, [{ text: "Hello", parts: { mentions: [], mentionSpans: [] } }]);
});

// fails if: the title is sent twice, or a conversation that already has its title from creating is renamed
it("a message that creates the conversation names it there, with no rename", async () => {
  const { api, onStarted } = home({ [NEW]: { status: 201, body: { ...CREATED, title: "Hello" } } });
  write("Hello");
  send();
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(api.bodies).toEqual([{ title: "Hello" }]);
  expect(api.requests.filter((call) => call.startsWith("PATCH"))).toEqual([]);
});

// fails if: a file that could not be attached is taken as attached, or says nothing, in each way it fails
it.each([
  ["the conversation could not start", { [NEW]: { status: 500, body: {} } }, "Try again in a moment."],
  [
    "the upload failed",
    { [NEW]: { status: 201, body: CREATED }, [UPLOAD]: { status: 500, body: {} } },
    "Try again in a moment.",
  ],
  ["the upload was refused", { [NEW]: { status: 201, body: CREATED }, [UPLOAD]: refused }, "Not this file."],
])("when %s, the file stays marked as not attached and the composer says why", async (_case, routes, why) => {
  const { onSignedOut } = home(routes);
  attach();
  expect(await screen.findByRole("alert")).toHaveTextContent(`Plan.md was not attached. ${why}`);
  expect(onSignedOut).not.toHaveBeenCalled();
  // #1380: the refused file stays on its card, marked, until it is removed; it is not sent.
  expect(
    within(screen.getByRole("list", { name: "Attachments" }))
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("data-state")),
  ).toEqual(["failed"]);
});

// fails if: a file creates a conversation per file, or a session that ended during the upload goes unnoticed
it("the second file uses the same conversation, and an upload refused for the session signs out", async () => {
  const { api, onSignedOut } = home({
    [NEW]: { status: 201, body: CREATED },
    [UPLOAD]: [
      { status: 201, body: FILE },
      { status: 401, body: {} },
    ],
  });
  attach();
  const chips = await screen.findByRole("list", { name: "Attachments" });
  await waitFor(() => expect(within(chips).getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  attach();
  await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  expect(api.requests.filter((call) => call === NEW)).toHaveLength(1);
});

// fails if: a conversation that could not be named holds the message back, or the rename's title reaches it anyway
it("a conversation started by a file keeps its message even if naming it fails", async () => {
  const { onStarted } = home({
    [NEW]: { status: 201, body: CREATED },
    [UPLOAD]: { status: 201, body: FILE },
    [`PATCH /api/conversations/${ID}`]: { status: 500, body: {} },
  });
  attach();
  const chips = await screen.findByRole("list", { name: "Attachments" });
  await waitFor(() => expect(within(chips).getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  write("Read this");
  send();
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(onStarted.mock.calls[0]?.[0]).toEqual(CREATED);
  expect(onStarted.mock.calls[0]?.[1]).toEqual([
    { text: "Read this", parts: { mentions: [], mentionSpans: [], attachments: [FILE] } },
  ]);
});

// fails if: a file sent alone gets no title, when a conversation can be named by it
it("a message of a file alone is named by the file", async () => {
  const { api, onStarted } = home({
    [NEW]: { status: 201, body: CREATED },
    [UPLOAD]: { status: 201, body: FILE },
    [`PATCH /api/conversations/${ID}`]: { status: 200, body: { ...CREATED, title: "Plan.md" } },
  });
  attach();
  const chips = await screen.findByRole("list", { name: "Attachments" });
  await waitFor(() => expect(within(chips).getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  send();
  await waitFor(() => expect(api.bodies).toContainEqual({ title: "Plan.md" }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(onStarted.mock.calls[0]?.[0]).toEqual({ ...CREATED, title: "Plan.md" });
});

// fails if: "Write with AI" has no conversation to act on, or a failure of it reads as a suggestion
it.each([
  [
    "the conversation could not start",
    { [NEW]: { status: 500, body: {} } },
    "Couldn't start the conversation. Try again.",
  ],
  ["the rewrite was refused", { [NEW]: { status: 201, body: CREATED }, [REWRITE]: refused }, "Not this file."],
  [
    "the rewrite failed",
    { [NEW]: { status: 201, body: CREATED }, [REWRITE]: { status: 500, body: {} } },
    "Failed (unavailable).",
  ],
])("when %s, Write with AI says so and leaves the draft", async (_case, routes, why) => {
  home(routes);
  write("draft");
  await rewrite();
  expect(await screen.findByText(why)).toBeVisible();
  expect(box()).toHaveValue("draft");
});

it("Write with AI creates the conversation once and brings the suggestion", async () => {
  const { api } = home({
    [NEW]: { status: 201, body: CREATED },
    [REWRITE]: { status: 200, body: { text: "A better draft" } },
  });
  write("draft");
  await rewrite();
  expect(await screen.findByText("A better draft")).toBeVisible();
  expect(api.requests.filter((call) => call === NEW)).toHaveLength(1);
  expect(box()).toHaveValue("draft");
});

it("Write with AI signs out when the session ended, saying the app's words about it", async () => {
  const { onSignedOut } = home({
    [NEW]: { status: 201, body: CREATED },
    [REWRITE]: { status: 401, body: {} },
  });
  write("draft");
  await rewrite();
  await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Failed (unexpected).")).toBeVisible();
  expect(box()).toHaveValue("draft");
});

// fails if: a question sends at once, or does not reach the message
it("a suggestion only fills the message", () => {
  const { api } = home({});
  fireEvent.click(screen.getByRole("button", { name: "Help me plan an agent for a task I keep repeating" }));
  expect(box()).toHaveValue("Help me plan an agent for a task I keep repeating");
  expect(box()).toHaveFocus();
  expect(api.requests).toEqual([]);
});

// fails if: nobody can be mentioned here, and an @ in the text breaks the send, or a list opens for it
it("the home offers no mention, and an @ is only text", async () => {
  const { onStarted } = home({ [NEW]: { status: 201, body: CREATED } });
  expect(screen.queryByRole("button", { name: "Mention someone" })).toBeNull();
  write("Hello @team");
  expect(screen.queryByRole("listbox")).toBeNull();
  send();
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(onStarted.mock.calls[0]?.[1]).toEqual([{ text: "Hello @team", parts: { mentions: [], mentionSpans: [] } }]);
});

// fails if (review of #801): what is sent while creating starts a second conversation, is lost, or goes out of order
it("what is sent while the conversation is created goes with the first, in order, on one conversation", async () => {
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, onStarted } = home({ [NEW]: creating.promise });
  for (const text of ["alpha", "beta"]) {
    write(text);
    send();
  }
  await act(async () => creating.resolve({ status: 201, body: CREATED }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(api.requests.filter((call) => call === NEW)).toHaveLength(1);
  expect(onStarted.mock.calls[0]?.[1].map((message: { text: string }) => message.text)).toEqual(["alpha", "beta"]);
});

// fails if (review of #801): a failure loses what was sent while waiting, or what the person is writing now
it("a failure to create gives back everything sent, ahead of what is being written", async () => {
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  home({ [NEW]: creating.promise });
  for (const text of ["alpha", "beta"]) {
    write(text);
    send();
  }
  write("still writing");
  await act(async () => creating.resolve({ status: 500, body: {} }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the conversation. Try again.");
  expect(box()).toHaveValue("alpha\n\nbeta\n\nstill writing");
});

// fails if: leaving the home while the conversation is created breaks when it fails, with nowhere to give it back
it("a failure after leaving the home ends quietly", async () => {
  const creating = Promise.withResolvers<{ status: number; body: unknown }>();
  const { onStarted, onSignedOut, unmount } = home({ [NEW]: creating.promise });
  write("alpha");
  send();
  unmount();
  await act(async () => creating.resolve({ status: 500, body: {} }));
  expect(onStarted).not.toHaveBeenCalled();
  expect(onSignedOut).not.toHaveBeenCalled();
});

// fails if: a fresh home fills an undefined question or a changed question leaves the old text in the composer
it("the home fills only a supplied question and follows a new suggested question", () => {
  const api = fakeApiFetch({});
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    user: USER,
    failureText: () => "Offline",
    onSignedOut: () => undefined,
    onStarted: () => undefined,
  };
  const view = render(<ConversationHome {...props} />);
  expect(box()).toHaveValue("");
  view.rerender(<ConversationHome {...props} asking="Help me create a new skill" />);
  expect(box()).toHaveValue("Help me create a new skill");
  view.rerender(<ConversationHome {...props} asking="Help me write a review" />);
  expect(box()).toHaveValue("Help me write a review");
  write("My unfinished draft");
  view.rerender(<ConversationHome {...props} />);
  expect(box()).toHaveValue("My unfinished draft");
  expect(api.requests).toEqual([]);
});

// fails if: a home opened for an agent starts a conversation with Metis, or offers Metis's questions (ADR-0169)
it("a home opened for an agent starts the conversation with that agent and asks it", async () => {
  const oracle = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e9", name: "Oracle" };
  const { api, onStarted } = home(
    { [NEW]: { status: 201, body: { ...CREATED, title: "Refunds?", agentId: oracle.id } } },
    oracle,
  );
  expect(box().getAttribute("placeholder")).toBe("Ask Oracle…");
  expect(screen.queryByRole("list", { name: "Suggested questions" })).toBeNull();
  write("Refunds?");
  send();
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(api.bodies).toEqual([{ title: "Refunds?", agentId: oracle.id }]);
});

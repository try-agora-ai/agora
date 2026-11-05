import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useConversations } from "@/hooks/use-conversations.ts";
import { type ApiClient, createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ConversationList, NewConversationItem } from "./conversation-list.tsx";

// #900: the history in the sidebar: each action by its name, by keyboard, and what each answer leaves on screen.

const A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  title: "Plan the launch",
  createdAt: "2026-10-05T10:00:00.000Z",
};
const B = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
  title: "Older question",
  createdAt: "2026-10-01T10:00:00.000Z",
};
const LIST = "/api/conversations";
const LISTED = { status: 200, body: { conversations: [A, B] } };

afterEach(() => {
  vi.useRealTimers();
});

function History({
  client,
  selectedId,
  onOpen,
  onDeleted,
}: {
  client: ApiClient;
  selectedId: string | null;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const history = useConversations({
    client,
    enabled: true,
    onSignedOut: () => undefined,
    failureText: () => "Failed.",
  });
  return (
    <SidebarProvider>
      <nav aria-label="Sidebar">
        <NewConversationItem active={selectedId === null} onOpen={() => onOpen("new")} />
        <ConversationList history={history} selectedId={selectedId} onOpen={onOpen} onDeleted={onDeleted} />
      </nav>
    </SidebarProvider>
  );
}

function Slow({ answer }: { answer: Promise<{ status: number; body: unknown }> }) {
  const [client] = useState(() => createApiClient({ fetch: fakeApiFetch({ [LIST]: answer }).fetch }));
  return <History client={client} selectedId={null} onOpen={() => undefined} onDeleted={() => undefined} />;
}

function renderHistory(routes: Parameters<typeof fakeApiFetch>[0], selectedId: string | null = null) {
  const api = fakeApiFetch({ [LIST]: LISTED, ...routes });
  const onOpen = vi.fn();
  const onDeleted = vi.fn();
  render(
    <History
      client={createApiClient({ fetch: api.fetch })}
      selectedId={selectedId}
      onOpen={onOpen}
      onDeleted={onDeleted}
    />,
  );
  return { api, onOpen, onDeleted };
}
const links = () =>
  within(screen.getByRole("list", { name: "Conversations" }))
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const menuOf = async (title: string) => {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
  return screen.findByRole("menu");
};
const choose = async (title: string, item: string) =>
  fireEvent.click(within(await menuOf(title)).getByRole("menuitem", { name: item }));

it("lists the conversations in the order of the API, with only the open one current", async () => {
  renderHistory({}, B.id);
  await screen.findByRole("link", { name: "Older question" });
  expect(links()).toEqual([
    ["Plan the launch", `/conversations/${A.id}`],
    ["Older question", `/conversations/${B.id}`],
  ]);
  expect(screen.getByRole("link", { name: "Older question" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Plan the launch" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: "Plan the launch" }).closest("[data-active]")).toHaveAttribute(
    "data-active",
    "false",
  );
  expect(screen.queryByText("No conversations yet")).toBeNull();
});

it("New conversation leads to the home, and is current only there", () => {
  const { onOpen } = renderHistory({ [LIST]: Promise.withResolvers<never>().promise });
  const link = screen.getByRole("link", { name: "New conversation" });
  expect(link).toHaveAttribute("href", "/conversations");
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link.closest("[data-active]")).toHaveAttribute("data-active", "true");
  fireEvent.click(link);
  expect(onOpen).toHaveBeenCalledWith("new");
});

it("a conversation opens by its link, and one without a title reads as New conversation", async () => {
  const untitled = { ...A, title: null };
  const { onOpen } = renderHistory({ [LIST]: { status: 200, body: { conversations: [untitled] } } }, "other");
  const link = await within(await screen.findByRole("list", { name: "Conversations" })).findByRole("link", {
    name: "New conversation",
  });
  fireEvent.click(link);
  expect(onOpen).toHaveBeenCalledWith(A.id);
  expect(await screen.findByRole("button", { name: "Actions for New conversation" })).toBeEnabled();
});

// fails if: the history reads as empty or filled while it has not answered, or empty when it failed
it("says it is empty only once the list answered so", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderHistory({ [LIST]: held.promise });
  expect(screen.queryByText("No conversations yet")).toBeNull();
  await act(async () => held.resolve({ status: 200, body: { conversations: [] } }));
  expect(await screen.findByText("No conversations yet")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a list that could not be read says so, not empty, and Try again reads it", async () => {
  renderHistory({ [LIST]: [{ status: 500, body: {} }, LISTED] });
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed.");
  expect(screen.queryByText("No conversations yet")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "Older question" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: Show more stays when nothing is left, stays beside its own error, or does not retry
it("Show more brings the next page; a failure takes its place until Try again", async () => {
  const third = { ...B, id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3", title: "Third" };
  const { api } = renderHistory({
    [LIST]: { status: 200, body: { conversations: [A, B], next: B.id } },
    [`${LIST}?before=${B.id}`]: [
      { status: 500, body: {} },
      { status: 200, body: { conversations: [third] } },
    ],
  });
  const more = await screen.findByRole("button", { name: "Show more conversations" });
  expect(more).toHaveTextContent("Show more");
  fireEvent.click(more);
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed.");
  expect(screen.queryByRole("button", { name: "Show more conversations" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "Third" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show more conversations" })).toBeNull();
  expect(api.requests.filter((request) => request.includes("before="))).toHaveLength(2);
});

it("Show more is held while its page is on its way", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderHistory({
    [LIST]: { status: 200, body: { conversations: [A, B], next: B.id } },
    [`${LIST}?before=${B.id}`]: held.promise,
  });
  const more = await screen.findByRole("button", { name: "Show more conversations" });
  fireEvent.click(more);
  await waitFor(() => expect(more).toBeDisabled());
  await act(async () => held.resolve({ status: 200, body: { conversations: [] } }));
});

// fails if: the menu is held for nothing, or does not name what it acts on
it("the menu of a row is open to the keyboard, and names its two actions", async () => {
  renderHistory({});
  const button = await screen.findByRole("button", { name: "Actions for Plan the launch" });
  expect(button).toBeEnabled();
  const menu = await menuOf("Plan the launch");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Rename", "Delete"]);
});

it("Rename saves a new title, in the history", async () => {
  const { api } = renderHistory({
    [`PATCH ${LIST}/${A.id}`]: { status: 200, body: { ...A, title: "Launch notes" } },
  });
  await choose("Plan the launch", "Rename");
  const dialog = await screen.findByRole("dialog", { name: "Rename conversation" });
  const title = within(dialog).getByRole("textbox", { name: "Title" });
  expect(title).toHaveValue("Plan the launch");
  expect(title).toHaveAttribute("placeholder", "e.g. Launch notes");
  fireEvent.change(title, { target: { value: "Launch notes" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await screen.findByRole("link", { name: "Launch notes" })).toBeVisible();
  expect(api.bodies).toEqual([{ title: "Launch notes" }]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: the title's own rule, limit or counter give way to a Room name's
it("Rename refuses what the contract refuses, counts to its limit and keeps the text on a failure", async () => {
  const { api } = renderHistory({ [`PATCH ${LIST}/${A.id}`]: { status: 500, body: {} } });
  await choose("Plan the launch", "Rename");
  const dialog = await screen.findByRole("dialog");
  const title = within(dialog).getByRole("textbox", { name: "Title" });
  expect(within(dialog).getByText("Up to 80 characters.")).toBeVisible();
  fireEvent.change(title, { target: { value: "x".repeat(70) } });
  expect(within(dialog).getByText("Up to 80 characters. (70/80)")).toBeVisible();
  fireEvent.change(title, { target: { value: "x".repeat(81) } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByText("Use at most 80 characters for the title. (81/80)")).toBeVisible();
  fireEvent.change(title, { target: { value: "   " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByText("Enter a title for the conversation.")).toBeVisible();
  expect(api.requests.some((request) => request.startsWith("PATCH"))).toBe(false);
  fireEvent.change(title, { target: { value: "Better" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't rename the conversation. Try again.");
  expect(title).toHaveValue("Better");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: Delete does not ask first, names nothing, is not held on its way, or leaves the open one on screen
it("Delete asks first, is held on its way, and leaves the open conversation for the home", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, onDeleted } = renderHistory({ [`DELETE ${LIST}/${A.id}`]: held.promise }, A.id);
  await choose("Plan the launch", "Delete");
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Plan the launch?" });
  expect(api.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(await within(dialog).findByText("Deleting the conversation…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Deleting…" })).toBeDisabled();
  await act(async () => held.resolve({ status: 204, body: null }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(onDeleted).toHaveBeenCalledWith(A.id);
  expect(screen.queryByRole("link", { name: "Plan the launch" })).toBeNull();
  expect(screen.getByRole("link", { name: "Older question" })).toBeVisible();
});

it("Delete of another conversation keeps the open one and leaves the focus on New conversation", async () => {
  const { onDeleted } = renderHistory({ [`DELETE ${LIST}/${B.id}`]: { status: 204, body: null } }, A.id);
  await choose("Older question", "Delete");
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Older question" })).toBeNull());
  expect(onDeleted).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("link", { name: "New conversation" })).toHaveFocus());
});

// fails if: a failure closes the dialog, the error outlives the next opening, or Cancel does nothing
it("a failed Delete keeps the dialog and the conversation; its error goes with the next try and the next opening", async () => {
  const hold = Promise.withResolvers<{ status: number; body: unknown }>();
  const { onDeleted } = renderHistory(
    {
      [`DELETE ${LIST}/${A.id}`]: [{ status: 500, body: {} }, hold.promise, { status: 500, body: {} }],
    },
    A.id,
  );
  await choose("Plan the launch", "Delete");
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't delete the conversation. Try again.");
  expect(onDeleted).not.toHaveBeenCalled();
  expect(document.querySelector(`a[href$="${A.id}"]`)).not.toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await within(dialog).findByText("Deleting the conversation…");
  expect(within(dialog).queryByRole("alert")).toBeNull();
  await act(async () => hold.resolve({ status: 500, body: {} }));
  await within(dialog).findByRole("alert");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await choose("Plan the launch", "Delete");
  expect(within(await screen.findByRole("alertdialog")).queryByRole("alert")).toBeNull();
});

// fails if: the skeleton shows when there is a list or an error, or not at all while the first answer is slow
it("after a second without an answer, and only then, the list holds its place", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { container } = render(<Slow answer={held.promise} />);
  const skeleton = () => container.querySelector('[data-slot="skeleton"]');
  expect(skeleton()).toBeNull();
  await act(async () => vi.advanceTimersByTime(1_100));
  expect(skeleton()).not.toBeNull();
  await act(async () => held.resolve(LISTED));
  await act(async () => vi.advanceTimersByTime(0));
  expect(skeleton()).toBeNull();
});

it("a slow list that failed shows its error with no skeleton", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { container } = render(<Slow answer={Promise.resolve({ status: 500, body: {} })} />);
  await act(async () => vi.advanceTimersByTime(1_100));
  expect(screen.getByRole("alert")).toHaveTextContent("Failed.");
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
});

// fails if (review of #900): the dialog names nothing, "Delete undefined?", during its way out
it("Delete keeps naming the conversation while its dialog closes", async () => {
  // jsdom does not animate: an exit animation by name is what keeps the closing dialog on the page, as in a browser.
  const exit = document.createElement("style");
  exit.textContent = '[role="alertdialog"][data-state="closed"] { animation-name: exit; }';
  document.head.append(exit);
  renderHistory({});
  await choose("Plan the launch", "Delete");
  const dialog = await screen.findByRole("alertdialog", { name: "Delete Plan the launch?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(dialog).toHaveAttribute("data-state", "closed"));
  expect(dialog).toHaveTextContent("Delete Plan the launch?");
  exit.remove();
});

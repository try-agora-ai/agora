import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useDirectMessages } from "@/hooks/use-direct-messages.ts";
import { createApiClient } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { portraitImages } from "@/testing/portrait-images.ts";
import { DirectMessageList } from "./direct-message-list.tsx";

// ADR-0135: the person's direct messages in Work's sidebar, and "New direct message".

const BEA = "user_0199e5c2-7f3a-7b4c-8d61-000000000002";
const CID = "user_0199e5c2-7f3a-7b4c-8d61-000000000003";
const WITH_BEA = "room_0199e5c2-7f3a-7b4c-8d61-000000000010";
const WITH_CID = "room_0199e5c2-7f3a-7b4c-8d61-000000000011";

const summary = (id: string, userId: string, name: string, unread: number) => ({
  id,
  with: { id: userId, name },
  lastActivityAt: "2026-11-19T10:00:00.000Z",
  unread,
});

function List({
  fetch,
  realtime,
  onOpen,
}: {
  fetch: typeof globalThis.fetch;
  realtime: Realtime;
  onOpen: (id: string) => void;
}) {
  const [client] = useState(() => createApiClient({ fetch }));
  const list = useDirectMessages({
    client,
    realtime,
    enabled: true,
    onSignedOut: () => undefined,
    failureText: () => "Couldn't load.",
  });
  return (
    <SidebarProvider>
      <DirectMessageList client={client} list={list} selectedId={null} onOpen={onOpen} />
    </SidebarProvider>
  );
}

/** The section's badge, by what a screen reader hears of it. */
const badge = () => screen.queryByText("unread direct messages", { exact: false })?.parentElement ?? null;

function renderList(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  const onOpen = vi.fn();
  render(<List fetch={api.fetch} realtime={live.realtime} onOpen={onOpen} />);
  return { onOpen, live };
}

// fails if: a direct message is not listed by the other person's name, its unread count is lost, or its link is not
// the Room's address
it("lists each direct message by the other person's name with what is unread", async () => {
  renderList({
    "/api/direct-messages": {
      status: 200,
      body: { directMessages: [summary(WITH_BEA, BEA, "Bea", 2), summary(WITH_CID, CID, "Cid", 0)] },
    },
  });

  const list = await screen.findByRole("list", { name: "Direct messages" });
  const links = within(list).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([`/rooms/${WITH_BEA}`, `/rooms/${WITH_CID}`]);
  expect(links[0]).toHaveTextContent("Bea");
  expect(links[0]).toHaveTextContent("2");
  expect(links[1]).toHaveTextContent("Cid");
  expect(links[1]).not.toHaveTextContent("0");
});

// fails if: the section does not add up what the other people wrote unread, or shows a badge with nothing unread
it("badges the Direct messages section with everything unread", async () => {
  renderList({
    "/api/direct-messages": {
      status: 200,
      body: { directMessages: [summary(WITH_BEA, BEA, "Bea", 2), summary(WITH_CID, CID, "Cid", 3)] },
    },
  });

  await screen.findByRole("list", { name: "Direct messages" });
  expect(badge()).toHaveTextContent("5 unread direct messages");
});

// fails if: a direct message the other person wrote in waits for the next poll although the person's channel said so
it("reads the list again when the person's channel says the other person wrote", async () => {
  const { live } = renderList({
    "/api/direct-messages": [
      { status: 200, body: { directMessages: [summary(WITH_BEA, BEA, "Bea", 0)] } },
      { status: 200, body: { directMessages: [summary(WITH_BEA, BEA, "Bea", 1)] } },
    ],
  });
  const list = await screen.findByRole("list", { name: "Direct messages" });
  expect(badge()).toBeNull();
  // The person's channel is open while a Room is followed.
  live.realtime.follow(WITH_BEA, { position: () => undefined, event: () => undefined, ended: () => undefined });
  await waitFor(() => expect(live.opened).toHaveLength(1));

  live.latest().emit("room.attention", { roomId: WITH_BEA, kind: "direct_message" });

  await waitFor(() => expect(within(list).getByRole("link")).toHaveTextContent("1"));
  expect(badge()).toHaveTextContent("1 unread direct messages");
});

// fails if: an empty list shows nothing to say so
it("says when there is no direct message yet", async () => {
  renderList({ "/api/direct-messages": { status: 200, body: { directMessages: [] } } });

  expect(await screen.findByText("No direct messages yet")).toBeInTheDocument();
});

// fails if: "New direct message" does not offer the other people, does not open the one picked, or keeps the dialog
// open after it
it("opens a direct message with the person picked in New direct message", async () => {
  const { onOpen } = renderList({
    // The list read again after the opening has the new one, where its activity puts it.
    "/api/direct-messages": [
      { status: 200, body: { directMessages: [] } },
      { status: 200, body: { directMessages: [summary(WITH_CID, CID, "Cid", 0)] } },
    ],
    "/api/direct-messages/people": {
      status: 200,
      body: {
        people: [
          { id: BEA, name: "Bea" },
          { id: CID, name: "Cid" },
        ],
      },
    },
    "POST /api/direct-messages": { status: 201, body: summary(WITH_CID, CID, "Cid", 0) },
  });

  fireEvent.click(await screen.findByRole("button", { name: "New direct message" }));
  const dialog = await screen.findByRole("dialog", { name: "New direct message" });
  await within(dialog).findByRole("button", { name: /Bea/ });
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Find a person" }), { target: { value: "ci" } });
  expect(within(dialog).queryByRole("button", { name: /Bea/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: /Cid/ }));

  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(WITH_CID));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(within(screen.getByRole("list", { name: "Direct messages" })).getByRole("link")).toHaveTextContent("Cid");
});

// fails if: a person who left the workspace meanwhile is opened anyway, or the refusal is not shown
it("says so when the person picked is no longer in the workspace", async () => {
  const { onOpen } = renderList({
    "/api/direct-messages": { status: 200, body: { directMessages: [] } },
    "/api/direct-messages/people": { status: 200, body: { people: [{ id: BEA, name: "Bea" }] } },
    "POST /api/direct-messages": {
      status: 404,
      body: { type: "about:blank", status: 404, code: "not_found", title: "Not found" },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "New direct message" }));
  fireEvent.click(await screen.findByRole("button", { name: /Bea/ }));

  expect(await screen.findByRole("alert")).toHaveTextContent("This person isn't in the workspace anymore.");
  expect(onOpen).not.toHaveBeenCalled();
});

// fails if: opening an older direct message again moves it to the top, though nothing new was written in it
it("opening an older direct message again keeps the list in the order of its activity", async () => {
  const LIST = {
    status: 200,
    body: {
      directMessages: [
        { ...summary(WITH_BEA, BEA, "Bea", 0), lastActivityAt: "2026-11-19T11:00:00.000Z" },
        summary(WITH_CID, CID, "Cid", 0),
      ],
    },
  };
  const { onOpen } = renderList({
    "/api/direct-messages": LIST,
    "/api/direct-messages/people": { status: 200, body: { people: [{ id: CID, name: "Cid" }] } },
    "POST /api/direct-messages": { status: 200, body: summary(WITH_CID, CID, "Cid", 0) },
  });
  await screen.findByRole("list", { name: "Direct messages" });

  fireEvent.click(screen.getByRole("button", { name: "New direct message" }));
  fireEvent.click(await screen.findByRole("button", { name: /Cid/ }));

  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(WITH_CID));
  const links = within(screen.getByRole("list", { name: "Direct messages" })).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([`/rooms/${WITH_BEA}`, `/rooms/${WITH_CID}`]);
});

// fails if: a direct message with someone who has a photo keeps the icon, the photo is not the Ágora's copy, or one
// without a photo loses its icon (ADR-0137)
it("a direct message shows the other person's photo in place of the icon, and the icon without one", async () => {
  portraitImages();
  renderList({
    "/api/direct-messages": {
      status: 200,
      body: {
        directMessages: [
          { ...summary(WITH_BEA, BEA, "Bea", 0), with: { id: BEA, name: "Bea", photoVersion: "7" } },
          summary(WITH_CID, CID, "Cid", 0),
        ],
      },
    },
  });

  const bea = await screen.findByRole("link", { name: /Bea/ });
  expect(bea.querySelector("img")).toHaveAttribute("src", `/api/people/${BEA}/photo?v=7`);
  const cid = screen.getByRole("link", { name: /Cid/ });
  expect(cid.querySelector("img")).toBeNull();
  expect(cid.querySelector("svg")).not.toBeNull();
});

// fails if: "New direct message" lists the people without their photos
it("New direct message shows each person's photo, and the initials without one", async () => {
  portraitImages();
  renderList({
    "/api/direct-messages": { status: 200, body: { directMessages: [] } },
    "/api/direct-messages/people": {
      status: 200,
      body: {
        people: [
          { id: BEA, name: "Bea Souza", photoVersion: "7" },
          { id: CID, name: "Cid Lima", photoVersion: null },
        ],
      },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "New direct message" }));
  const dialog = await screen.findByRole("dialog", { name: "New direct message" });

  const bea = await within(dialog).findByRole("button", { name: /Bea/ });
  await waitFor(() => expect(bea.querySelector("img")).toHaveAttribute("src", `/api/people/${BEA}/photo?v=7`));
  expect(within(dialog).getByRole("button", { name: /Cid/ })).toHaveTextContent("CL");
});

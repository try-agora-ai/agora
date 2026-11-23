import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { portraitImages } from "@/testing/portrait-images.ts";
import { ROOM_A, USER } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #1235: the name or the face of who wrote a message opens a card of who they are, with only what the Room shows.

const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const CAIO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";

const at = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: "2026-10-02T10:00:00.000Z",
});

const ATLAS_READ = {
  id: ATLAS,
  name: "Atlas",
  description: "Answers questions about the handbook.",
  instructions: "Be brief.",
  model: { id: "gpt-6-luna", name: "GPT-6 Luna" },
  version: 2,
  archived: false,
  createdBy: { id: BEA, name: "Bea Souza" },
  editedBy: { id: BEA, name: "Bea Souza" },
  canManage: false,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};

function renderRoom(
  options: {
    beaStatus?: "active" | "suspended";
    agentRead?: { status: number; body: unknown };
    onMessage?: (userId: string) => Promise<string | null>;
    onOpenAgent?: (agentId: string) => void;
  } = {},
) {
  portraitImages();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}/events`]: {
      status: 200,
      body: {
        events: [
          {
            ...at(1),
            type: "message.posted",
            author: { type: "user", id: BEA },
            payload: { text: "Ready for review." },
          },
          { ...at(2), type: "message.posted", author: { type: "user", id: USER.id }, payload: { text: "Thanks!" } },
          { ...at(3), type: "message.posted", author: { type: "user", id: CAIO }, payload: { text: "Signing off." } },
          {
            ...at(4),
            type: "member.removed",
            author: { type: "user", id: USER.id },
            payload: { userId: CAIO, name: "Caio Lima" },
          },
          {
            ...at(5),
            type: "message.posted",
            author: { type: "agent", id: ATLAS },
            payload: { text: "The handbook says yes." },
          },
        ],
        lastSeq: 5,
      },
    },
    [`/api/agents/${ATLAS}`]: options.agentRead ?? { status: 200, body: ATLAS_READ },
  });
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{
        ...ROOM_A,
        members: [
          { userId: USER.id, name: USER.name, photoVersion: null, role: "admin" },
          { userId: BEA, name: "Bea Souza", photoVersion: "7", role: "admin", status: options.beaStatus ?? "active" },
        ],
        agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
      }}
      workspaceName="Acme"
      user={USER}
      navigate={() => undefined}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      failureText={() => "Unavailable"}
      onMessage={options.onMessage}
      onOpenAgent={options.onOpenAgent}
    />,
  );
}

async function messageOf(text: string) {
  const message = (await screen.findByText(text)).closest("article");
  if (!message) throw new Error("The message has no article");
  return message;
}

// fails if: a person's name opens nothing, or the card misses their photo, name or role, or Message is not the DM path
it("a person's card shows their photo, name and Room role, and Message opens the direct message", async () => {
  const onMessage = vi.fn(async () => null);
  renderRoom({ onMessage });

  fireEvent.click(within(await messageOf("Ready for review.")).getByRole("button", { name: "Bea Souza" }));

  const card = await screen.findByRole("dialog", { name: "Bea Souza" });
  expect(within(card).getByText("Bea Souza")).toBeInTheDocument();
  expect(within(card).getByText("Room admin")).toBeInTheDocument();
  expect(await within(card).findByRole("presentation")).toHaveAttribute("src", `/api/people/${BEA}/photo?v=7`);
  fireEvent.click(within(card).getByRole("button", { name: "Message" }));
  expect(onMessage).toHaveBeenCalledWith(BEA);
});

// fails if: the face beside the message does not open the same card
it("the face beside a person's message opens their card", async () => {
  renderRoom();

  const face = (await messageOf("Ready for review.")).querySelector("[data-author-face]");
  if (!(face instanceof HTMLElement)) throw new Error("The message has no face to open");
  fireEvent.click(face);

  expect(await screen.findByRole("dialog", { name: "Bea Souza" })).toBeInTheDocument();
});

// fails if: the reader's own message offers a card with Message to themself
it("one's own message opens no card and offers no Message", async () => {
  renderRoom({ onMessage: async () => null });

  const own = await messageOf("Thanks!");
  expect(within(own).queryByRole("button", { name: USER.name })).toBeNull();
  expect(own.querySelector("[data-author-face]")).toBeNull();
});

// fails if: a person suspended in the Room is offered Message, or their card hides the suspension
it("a suspended person's card shows the state, without Message", async () => {
  renderRoom({ beaStatus: "suspended", onMessage: async () => null });

  fireEvent.click(within(await messageOf("Ready for review.")).getByRole("button", { name: "Bea Souza" }));

  const card = await screen.findByRole("dialog", { name: "Bea Souza" });
  expect(within(card).getByText("Suspended")).toBeInTheDocument();
  expect(within(card).queryByRole("button", { name: "Message" })).toBeNull();
});

// fails if: a person who left the Room is offered Message, or shown a role they no longer have
it("the card of a person who left shows it, without role nor Message", async () => {
  renderRoom({ onMessage: async () => null });

  fireEvent.click(within(await messageOf("Signing off.")).getByRole("button", { name: "Caio Lima" }));

  const card = await screen.findByRole("dialog", { name: "Caio Lima" });
  expect(within(card).getByText("No longer in this Room")).toBeInTheDocument();
  expect(within(card).queryByText(/Room (admin|member)/)).toBeNull();
  expect(within(card).queryByRole("button", { name: "Message" })).toBeNull();
});

// fails if: an agent's card misses its description or creator, or Open agent does not lead to its page
it("an agent's card shows its description and who created it, and Open agent opens it", async () => {
  const onOpenAgent = vi.fn();
  renderRoom({ onOpenAgent });

  fireEvent.click(within(await messageOf("The handbook says yes.")).getByRole("button", { name: "Atlas" }));

  const card = await screen.findByRole("dialog", { name: "Atlas" });
  expect(await within(card).findByText("Answers questions about the handbook.")).toBeInTheDocument();
  expect(within(card).getByText("Created by Bea Souza")).toBeInTheDocument();
  fireEvent.click(within(card).getByRole("button", { name: "Open agent" }));
  expect(onOpenAgent).toHaveBeenCalledWith(ATLAS);
});

// fails if: a person the API does not show the agent to is offered Open agent, or its description
it("an agent the person cannot see keeps to its name, without Open agent", async () => {
  renderRoom({
    onOpenAgent: () => undefined,
    agentRead: { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
  });

  fireEvent.click(within(await messageOf("The handbook says yes.")).getByRole("button", { name: "Atlas" }));

  const card = await screen.findByRole("dialog", { name: "Atlas" });
  await vi.waitFor(() => expect(within(card).queryByText("Loading…")).toBeNull());
  expect(within(card).queryByText(/Created by/)).toBeNull();
  expect(within(card).queryByRole("button", { name: "Open agent" })).toBeNull();
});

// fails if: the card does not open from the keyboard, Esc does not close it, or the focus is lost when it closes
it("the card opens from the name as a button, closes with Esc and gives the focus back to the name", async () => {
  renderRoom({ onMessage: async () => null });

  const name = within(await messageOf("Ready for review.")).getByRole("button", { name: "Bea Souza" });
  // A native button: Enter and Space activate it as a click, in the browser.
  expect(name.tagName).toBe("BUTTON");
  name.focus();
  fireEvent.click(name);
  const card = await screen.findByRole("dialog", { name: "Bea Souza" });
  await vi.waitFor(() => expect(card.contains(document.activeElement)).toBe(true));

  fireEvent.keyDown(document.activeElement ?? card, { key: "Escape" });
  await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Bea Souza" })).toBeNull());
  await vi.waitFor(() => expect(name).toHaveFocus());
});

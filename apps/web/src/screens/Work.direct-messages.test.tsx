import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN, sidebar, USER } from "@/testing/render-app.tsx";

// ADR-0135: a direct message opens at a Room's address and reads as one: the other person's name in the header, and no
// Room details nor People, also when the list leaves it out (the other's, still empty) and it is opened by its address.

const DIRECT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza" };
const DETAIL = {
  status: 200,
  body: {
    id: DIRECT,
    name: "",
    createdAt: "2026-11-19T10:00:00.000Z",
    members: [
      { userId: BEA.id, name: BEA.name, role: "member" },
      { userId: USER.id, name: USER.name, role: "member" },
    ],
  },
};

beforeEach(() => window.history.replaceState(null, "", "/"));

// fails if: a direct message the list leaves out, opened by its address, shows a Room without a name or its details,
// or the People panel the address asks for
it("a direct message opened by its address, outside the list, shows the other's name and no People", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${DIRECT}`]: DETAIL,
      [`/api/rooms/${DIRECT}/events`]: NO_EVENTS,
    },
    `/rooms/${DIRECT}?panel=settings&section=people`,
  );
  window.history.replaceState(null, "", `/rooms/${DIRECT}?panel=settings&section=people`);

  // The first drawing of the Room already has it as a direct message: People never shows, not even for a moment.
  expect(await screen.findByRole("heading", { name: BEA.name, level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull();
  expect(screen.queryByRole("button", { description: "Open Room details" })).toBeNull();
});

// #1202: a direct message is named after the other person alone, like Google Chat: never with both names.
const ADA = { id: USER.id, name: USER.name };
const listed = (other: { id: string; name: string }) => ({
  status: 200,
  body: {
    directMessages: [{ id: DIRECT, with: other, lastActivityAt: "2026-11-19T10:00:00.000Z", unread: 0 }],
  },
});
const signedInAs = (person: { id: string; name: string }) => ({
  status: 200,
  body: { ...SIGNED_IN.body, user: { ...USER, ...person, email: "someone@example.com" } },
});

// fails if: the header, the tab, the sidebar or the composer of a direct message names it by both people, or by the
// person who reads it, instead of the other one; checked from each side
it.each([
  { me: ADA, other: BEA },
  { me: BEA, other: ADA },
])("$me.name sees the direct message by $other.name alone, on every surface", async ({ me, other }) => {
  const { unmount } = renderApp(
    {
      "/api/me": signedInAs(me),
      "/api/rooms": ROOMS,
      "/api/direct-messages": listed(other),
      [`/api/rooms/${DIRECT}`]: DETAIL,
      [`/api/rooms/${DIRECT}/events`]: NO_EVENTS,
    },
    `/rooms/${DIRECT}`,
  );

  const heading = await screen.findByRole("heading", { level: 1 });
  // ADR-0137: the face before the name is decorative (aria-hidden), so the name is what the heading says.
  expect(heading).toHaveAccessibleName(other.name);
  await waitFor(() => expect(document.title).toBe(`${other.name} · Agora`));
  const directMessages = within(sidebar()).getByRole("list", { name: "Direct messages" });
  expect(within(directMessages).getByRole("link")).toHaveAccessibleName(other.name);
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveAttribute(
    "placeholder",
    `Message ${other.name}…`,
  );
  // The person who reads it is never in its name.
  expect(heading.textContent).not.toContain(me.name);
  expect(document.title).not.toContain(me.name);
  unmount();
});

// fails if: naming a direct message by the other person renames a Room beside it
it("a Room keeps its own name while the person has a direct message", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      "/api/direct-messages": listed(BEA),
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );

  expect(await screen.findByRole("heading", { name: ROOM_A.name, level: 1 })).toBeInTheDocument();
  await waitFor(() => expect(document.title).toBe(`${ROOM_A.name} · Agora`));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveAttribute(
    "placeholder",
    `Message ${ROOM_A.name}…`,
  );
});

// fails if: while the direct message is read, its skeleton names it by both people, by the person who reads it, or by
// the Room's empty name, in the header, the tab or the composer's place
it.each([
  { me: ADA, other: BEA },
  { me: BEA, other: ADA },
])("while it loads, $me.name sees the direct message by $other.name alone", async ({ me, other }) => {
  let answer: (reply: typeof DETAIL) => void = () => undefined;
  const { unmount } = renderApp(
    {
      "/api/me": signedInAs(me),
      "/api/rooms": ROOMS,
      "/api/direct-messages": listed(other),
      [`/api/rooms/${DIRECT}`]: new Promise((resolve) => {
        answer = resolve;
      }),
      [`/api/rooms/${DIRECT}/events`]: NO_EVENTS,
    },
    `/rooms/${DIRECT}`,
  );

  // The list has answered; the direct message has not: what shows is its skeleton, hidden from assistive technology.
  await screen.findByRole("link", { name: other.name });
  const heading = await screen.findByRole("heading", { level: 1, hidden: true });
  expect(heading.closest("[aria-hidden]")).not.toBeNull();
  expect(heading.textContent).toBe(other.name);
  await waitFor(() => expect(document.title).toBe(`${other.name} · Agora`));
  expect(screen.getByText(`Message ${other.name}…`)).toBeInTheDocument();

  answer(DETAIL);
  expect(await screen.findByRole("heading", { name: other.name, level: 1 })).toBeInTheDocument();
  unmount();
});

import { PostMessageBody } from "@agora/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { wasRead, writes } from "@/testing/requests.ts";
import {
  NO_EVENTS,
  NO_ROOMS,
  ROOM_A,
  ROOM_B,
  ROOM_NEW,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
  WORKSPACE,
} from "../testing/render-app.tsx";

// A member of the workspace: an Owner who loses a Room goes back to reading it instead (#21, Work.all-rooms.test.tsx).
const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };

const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };

const expectEmptyRoom = (name: string) => {
  expect(screen.getByRole("heading", { level: 1, name })).toBeVisible();
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
};

const expectRoomNotFound = (heading: HTMLElement) => {
  expect(heading).toBeVisible();
  expect(
    screen.getByText(
      "This Room doesn't exist or you don't have access to it. If someone sent you a link, ask a Room admin to add you.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
};

// fails if: the Rooms the person is a member of are not listed in Work, in the order the API gives
it("Work lists the person's Rooms in the sidebar, in the API's order", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS });

  const rooms = await screen.findByRole("list", { name: "Rooms" });
  expect(
    within(rooms)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Product launch", `/rooms/${ROOM_A.id}`],
    ["Design team", `/rooms/${ROOM_B.id}`],
  ]);
});

const SUSPENDED_IN_B = { id: ROOM_B.id, name: ROOM_B.name, access: "suspended" };
const NO_ACCESS_TEXT = "You no longer have access to a Collection this Room uses. An Owner can give it back.";

/** design/299-room-access, Work / No access / Room open: the Room's name alone, why, and nothing of the Room. */
const expectNoAccess = async (name: string) => {
  expect(await screen.findByRole("heading", { level: 2, name: "No access" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name })).toBeVisible();
  expect(screen.getByText(NO_ACCESS_TEXT)).toBeVisible();
  expect(screen.queryByTitle("Open Room details")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("log", { name: "Conversation" })).toBeNull();
};

// fails if: a Room the person is suspended in leaves the list or looks like one they can open, or opening it asks
// for the Room or its log, or shows anything of it but its name (#3, P5)
it("a Room the person is suspended in is listed as No access, and opening it shows only its name, without its log", async () => {
  const { api } = renderApp({
    "/api/me": AS_MEMBER,
    "/api/rooms": { status: 200, body: { rooms: [ROOM_A, SUSPENDED_IN_B] } },
  });
  const rooms = await screen.findByRole("list", { name: "Rooms" });
  const link = within(rooms).getByRole("link", { name: "Design team No access" });

  fireEvent.click(link);

  await expectNoAccess("Design team");
  expect(link).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("note")).toBeNull();
  // #471: no shell of the Room either: its name in No access is all there is.
  expect(document.querySelector("[inert]")).toBeNull();
  expect(wasRead(api.requests, `/api/rooms/${ROOM_B.id}`)).toBe(false);
  expect(wasRead(api.requests, `/api/rooms/${ROOM_B.id}/events`)).toBe(false);
});

// fails if: a suspended Room's address shows its prefetched history, follows it, or leaves the reading alive.
it("a suspended Room's address cancels its speculative history and shows only No access", async () => {
  const history = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": { status: 200, body: { rooms: [ROOM_A, SUSPENDED_IN_B] } },
      [`/api/rooms/${ROOM_B.id}`]: NOT_FOUND,
      [`/api/rooms/${ROOM_B.id}/events`]: history.promise,
    },
    `/rooms/${ROOM_B.id}`,
  );

  await expectNoAccess("Design team");
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms"));
  expect(screen.queryByRole("heading", { level: 2, name: "Room not found" })).toBeNull();
  const index = api.requests.indexOf(`GET /api/rooms/${ROOM_B.id}/events`);
  expect(index).toBeGreaterThan(-1);
  expect(api.signals[index]?.aborted).toBe(true);
  await act(async () => history.resolve(NO_EVENTS));
  expect(live.opened).toHaveLength(0);
  expect(screen.queryByRole("log")).toBeNull();
});

// fails if: the stream ending with suspended keeps the conversation on screen or needs a reload, leaves a message in
// the page, says "Room not found", takes the Room out of the list, or asks the API for anything more (#3, P5, E5)
it("the stream ending with suspended swaps the open conversation for No access at once, with nothing of it left", async () => {
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: {
          events: [
            {
              seq: 1,
              eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
              type: "message.posted",
              author: { type: "user", id: USER.id },
              payload: { text: "The pricing draft is in the doc" },
              createdAt: "2026-10-02T10:00:00.000Z",
            },
          ],
          lastSeq: 1,
        },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByText("The pricing draft is in the doc");
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  const before = [...api.requests];

  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));

  await expectNoAccess("Product launch");
  expect(screen.getByRole("note")).toHaveTextContent("Your access to Product launch changed while you had it open.");
  expect(document.body.textContent).not.toContain("The pricing draft is in the doc");
  expect(within(sidebar()).getByRole("link", { name: "Product launch No access" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.queryByRole("heading", { level: 2, name: "Room not found" })).toBeNull();
  expect(api.requests).toEqual(before);
});

// fails if: losing the composer to a suspension is not announced in a live region that was already on the page, the
// announcement says anything of the conversation, or focus is left on the body instead of the No access title (#497)
it("the stream ending with suspended announces the lost access and moves focus to the No access title", async () => {
  const { live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: {
          events: [
            {
              seq: 1,
              eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
              type: "message.posted",
              author: { type: "user", id: USER.id },
              payload: { text: "The pricing draft is in the doc" },
              createdAt: "2026-10-02T10:00:00.000Z",
            },
          ],
          lastSeq: 1,
        },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByText("The pricing draft is in the doc");
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => screen.getByRole("textbox", { name: "Message" }).focus());
  // A live region inserted with its text is not announced by every screen reader: it has to be there before.
  const regionsBefore = screen.queryAllByRole("status");

  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));

  await expectNoAccess("Product launch");
  expect(regionsBefore.map((region) => region.textContent)).toContain("You no longer have access to Product launch.");
  expect(screen.getByRole("heading", { level: 2, name: "No access" })).toHaveFocus();
});

// fails if: a list asked for before the suspension, answered after it, shows the Room as one the person can open
it("a list asked for before the stream ended with suspended does not bring the Room back as open to them", async () => {
  const list = Promise.withResolvers<{ status: number; body: unknown }>();
  const { live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": list.promise,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));
  await expectNoAccess("Product launch");

  await act(async () => list.resolve(ROOMS));

  expect(await within(sidebar()).findByRole("link", { name: "Product launch No access" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).toBeVisible();
  await expectNoAccess("Product launch");
});

const DESIGN_TEAM_BACK = { status: 200, body: { rooms: [ROOM_A, ROOM_B] } };
const listReads = (requests: string[]) => requests.filter((request) => request === "GET /api/rooms");

// fails if: a person whose access comes back stays on No access until they reload: with the Room's stream gone,
// nothing reads their access again while its address is open (#3, P5)
it("on No access, the list is read again every 30 seconds, and the Room opens its conversation once access is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { api } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [{ status: 200, body: { rooms: [ROOM_A, SUSPENDED_IN_B] } }, DESIGN_TEAM_BACK],
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_B.id}`,
  );
  await expectNoAccess("Design team");

  await act(() => vi.advanceTimersByTimeAsync(29_000));
  expect(listReads(api.requests)).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 2, name: "No access" })).toBeNull();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).toHaveAttribute("aria-current", "page");
  expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}/events`);
  vi.useRealTimers();
});

// fails if: coming back to the tab with the Room on No access shows it as it was when the person left, after the
// stream ended with suspended
it("on No access after the stream ended with suspended, focusing the tab reads the list and gives the conversation back", async () => {
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, DESIGN_TEAM_BACK],
      [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
      [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, NO_EVENTS],
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));
  await expectNoAccess("Product launch");

  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.queryByRole("heading", { level: 2, name: "No access" })).toBeNull();
  expect(screen.queryByRole("note")).toBeNull();
  expect(listReads(api.requests)).toHaveLength(3);
});

// fails if: a list that marks the Room as No access leaves what the person wrote in the tab, to show again, still
// sending, when the Room opens once access is back (#3, P5)
it("a list that marks the open Room as No access drops what was written there, and it does not show again on return", async () => {
  const list = Promise.withResolvers<{ status: number; body: unknown }>();
  const neverAnswered = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [list.promise, ROOMS],
      [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
      [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`POST /api/rooms/${ROOM_A.id}/messages`]: neverAnswered.promise,
    },
    `/rooms/${ROOM_A.id}`,
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  expect(await screen.findByText("Draft before the suspension")).toBeVisible();

  await act(async () =>
    list.resolve({ status: 200, body: { rooms: [{ id: ROOM_A.id, name: ROOM_A.name, access: "suspended" }, ROOM_B] } }),
  );
  await expectNoAccess("Product launch");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.queryByText("Draft before the suspension")).toBeNull();
  expect(screen.queryByText("Sending…")).toBeNull();
});

// fails if: the stream ending with suspended leaves what the person wrote in the tab, to show again, still sending,
// when the Room opens once access is back (#3, P5)
it("the stream ending with suspended drops what was written in the Room, and it does not show again on return", async () => {
  const neverAnswered = Promise.withResolvers<{ status: number; body: unknown }>();
  const { live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, DESIGN_TEAM_BACK],
      [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
      [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`POST /api/rooms/${ROOM_A.id}/messages`]: neverAnswered.promise,
    },
    `/rooms/${ROOM_A.id}`,
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  expect(await screen.findByText("Draft before the suspension")).toBeVisible();

  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));
  await expectNoAccess("Product launch");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.queryByText("Draft before the suspension")).toBeNull();
  expect(screen.queryByText("Sending…")).toBeNull();
});

/** What the person wrote, as the API stored it: the reply to their send. */
const stored = (seq: number, eventId: string, text: string) => ({
  status: 201,
  body: {
    seq,
    eventId,
    type: "message.posted",
    author: { type: "user", id: USER.id },
    payload: { text },
    createdAt: "2026-10-24T10:00:00.000Z",
  },
});
const postedTexts = (bodies: unknown[]) =>
  bodies.flatMap((body) => (body && typeof body === "object" && "text" in body ? [body.text] : []));
/** The eventId of the last send of `text`, for the reply that stores it. */
const postedEventId = (bodies: unknown[], text: string) =>
  bodies
    .flatMap((body) =>
      body && typeof body === "object" && "text" in body && body.text === text && "eventId" in body
        ? [String(body.eventId)]
        : [],
    )
    .at(-1) ?? "";

// fails if: the late 404 of a message sent before the suspension drops what the person wrote after access came back,
// so the new message disappears and is never sent (#3, P5)
it("a late 404 to a message sent before the suspension keeps what was written after access came back, and sends it", async () => {
  const before = Promise.withResolvers<{ status: number; body: unknown }>();
  const after = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, DESIGN_TEAM_BACK],
      [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
      [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, after.promise],
    },
    `/rooms/${ROOM_A.id}`,
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  expect(await screen.findByText("Draft before the suspension")).toBeVisible();
  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));
  await expectNoAccess("Product launch");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  const back = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(back, { target: { value: "Written after access came back" } });
  fireEvent.keyDown(back, { key: "Enter" });
  expect(await screen.findByText("Written after access came back")).toBeVisible();

  await act(async () => before.resolve(NOT_FOUND));

  expect(screen.getByText("Written after access came back")).toBeVisible();
  await waitFor(() =>
    expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written after access came back"]),
  );
  const eventId = postedEventId(api.bodies, "Written after access came back");
  await act(async () => after.resolve(stored(1, eventId, "Written after access came back")));
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(screen.getByText("Written after access came back")).toBeVisible();
  expect(screen.queryByText("Draft before the suspension")).toBeNull();
});

// fails if: when this tab never learned of the suspension, the late 404 of a message sent before it drops what the
// person wrote after opening the Room again with access, still waiting behind it in the same queue (#3, P5)
it("a late 404 to a message sent while another Room was open keeps what was written after the Room opened again", async () => {
  const before = Promise.withResolvers<{ status: number; body: unknown }>();
  const after = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, ROOMS],
      [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
      [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
      [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, after.promise],
    },
    `/rooms/${ROOM_A.id}`,
  );
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  expect(await screen.findByText("Draft before the suspension")).toBeVisible();
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Design team" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Product launch" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(2));
  const back = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(back, { target: { value: "Written after the Room opened again" } });
  fireEvent.keyDown(back, { key: "Enter" });
  expect(await screen.findByText("Written after the Room opened again")).toBeVisible();

  await act(async () => before.resolve(NOT_FOUND));

  expect(screen.queryByText("Draft before the suspension")).toBeNull();
  expect(screen.getByText("Written after the Room opened again")).toBeVisible();
  await waitFor(() =>
    expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written after the Room opened again"]),
  );
  const eventId = postedEventId(api.bodies, "Written after the Room opened again");
  await act(async () => after.resolve(stored(1, eventId, "Written after the Room opened again")));
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(screen.getByText("Written after the Room opened again")).toBeVisible();
});

type Step = "history" | "late 404" | "write";
const ORDERS: Step[][] = [
  ["history", "late 404", "write"],
  ["history", "write", "late 404"],
  ["late 404", "history", "write"],
  ["late 404", "write", "history"],
  ["write", "history", "late 404"],
  ["write", "late 404", "history"],
];
const WAYS_BACK = ["another Room was open", "the stream ended with suspended"] as const;

// fails if: in any order of the Room's history answering, the late 404 of a message sent before the suspension and
// a new message written after access came back, the new message takes an old access period and the 404 drops it,
// so it disappears and is never sent (#3, P5)
it.each(WAYS_BACK.flatMap((way) => ORDERS.map((order) => [way, order.join(" → "), order] as const)))(
  "when %s, a message written after access came back is kept and sent, in the order %s",
  async (way, _order, steps) => {
    const before = Promise.withResolvers<{ status: number; body: unknown }>();
    const after = Promise.withResolvers<{ status: number; body: unknown }>();
    const history = Promise.withResolvers<{ status: number; body: unknown }>();
    const { api, live } = renderApp(
      {
        "/api/me": AS_MEMBER,
        "/api/rooms": way === "another Room was open" ? [ROOMS, ROOMS, ROOMS] : [ROOMS, ROOMS, DESIGN_TEAM_BACK],
        [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), roomDetail(ROOM_A)],
        [`/api/rooms/${ROOM_A.id}/events`]: [NO_EVENTS, history.promise],
        [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
        [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
        [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, after.promise],
      },
      `/rooms/${ROOM_A.id}`,
    );
    const composer = await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_A.id}/events`));
    fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(await screen.findByText("Draft before the suspension")).toBeVisible();
    if (way === "another Room was open") {
      fireEvent.click(within(sidebar()).getByRole("link", { name: "Design team" }));
      expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
      fireEvent.click(within(sidebar()).getByRole("link", { name: "Product launch" }));
    } else {
      await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
      const source = live.latest();
      act(() => source.emit("ready", { rooms: [] }));
      act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "suspended" }));
      await expectNoAccess("Product launch");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
    }
    // The Room is readable again and its composer takes text while its history has not answered.
    await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(2));
    const back = await screen.findByRole("textbox", { name: "Message" });

    for (const step of steps) {
      if (step === "history") await act(async () => history.resolve(NO_EVENTS));
      if (step === "late 404") await act(async () => before.resolve(NOT_FOUND));
      if (step === "write") {
        fireEvent.change(back, { target: { value: "Written after access came back" } });
        fireEvent.keyDown(back, { key: "Enter" });
        expect(await screen.findByText("Written after access came back")).toBeVisible();
      }
    }

    expect(screen.getByText("Written after access came back")).toBeVisible();
    await waitFor(() =>
      expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written after access came back"]),
    );
    const eventId = postedEventId(api.bodies, "Written after access came back");
    await act(async () => after.resolve(stored(1, eventId, "Written after access came back")));
    await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
    expect(screen.getByText("Written after access came back")).toBeVisible();
    expect(screen.queryByText("Draft before the suspension")).toBeNull();
  },
);

const SUSPENDED_AT = 4;
const memberAccessEvent = (seq: number, type: "member.suspended" | "member.reinstated") => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "system" },
  payload: { userId: USER.id, name: USER.name, collections: [] },
  createdAt: "2026-10-24T10:00:00.000Z",
});
/** The Room's history once access came back: the person's suspension and return are in it. */
const HISTORY_AFTER_RETURN = {
  status: 200,
  body: {
    events: [memberAccessEvent(SUSPENDED_AT, "member.suspended"), memberAccessEvent(5, "member.reinstated")],
    lastSeq: 5,
  },
};
const SUSPENDED_SINCE_OPENED = {
  status: 409,
  body: {
    type: "about:blank",
    title: "Suspended since the Room was opened",
    status: 409,
    code: "suspended_since_opened",
  },
};
/** The API's rule (#365): a message written in an opening read before the person's suspension is refused. */
const answerAsTheApi = (body: unknown, seq: number) => {
  const sent = PostMessageBody.parse(body);
  return sent.openedAtSeq !== undefined && sent.openedAtSeq < SUSPENDED_AT
    ? SUSPENDED_SINCE_OPENED
    : stored(seq, sent.eventId, sent.text);
};

const openedAt = (lastSeq: number) => ({ status: 200, body: { ...roomDetail(ROOM_A).body, lastSeq } });
const reopenProductLaunch = async () => {
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Design team" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Product launch" }));
};

// fails if: a message written in a Room opened again with access, before a suspension that came and went while its
// history was on its way, is sent without the reading it was written in (or with a later one, as that of the Room
// opened once more after the return), or is kept and sent after the return, in any order of the history, the late
// 404 of an older message and that new opening (#3, P5; the 4th round of the review of #364)
const AFTER_THE_RETURN = [
  ["history", "late 404"],
  ["late 404", "history"],
  ["history", "opened again", "late 404"],
] as const;
it.each(AFTER_THE_RETURN.map((steps) => [steps.join(" → "), steps] as const))(
  "a message written before a suspension is never sent after it, in the order %s",
  async (_order, steps) => {
    const before = Promise.withResolvers<{ status: number; body: unknown }>();
    const written = Promise.withResolvers<{ status: number; body: unknown }>();
    const history = Promise.withResolvers<{ status: number; body: unknown }>();
    const { api } = renderApp(
      {
        "/api/me": AS_MEMBER,
        "/api/rooms": [ROOMS, ROOMS, ROOMS, ROOMS, ROOMS],
        [`/api/rooms/${ROOM_A.id}`]: [openedAt(2), openedAt(3), openedAt(5)],
        [`/api/rooms/${ROOM_A.id}/events`]: [
          { status: 200, body: { events: [], lastSeq: 2 } },
          history.promise,
          HISTORY_AFTER_RETURN,
        ],
        [`/api/rooms/${ROOM_B.id}`]: [roomDetail(ROOM_B), roomDetail(ROOM_B)],
        [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
        [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, written.promise],
      },
      `/rooms/${ROOM_A.id}`,
    );
    const composer = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(await screen.findByText("Draft before the suspension")).toBeVisible();
    await reopenProductLaunch();
    await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(2));
    // Opened again with access, its history still on its way: what is written now is before the suspension.
    const back = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(back, { target: { value: "Written before the suspension" } });
    fireEvent.keyDown(back, { key: "Enter" });
    expect(await screen.findByText("Written before the suspension")).toBeVisible();

    // The grant is taken and given back; the history and the 404 of the older message arrive after it.
    for (const step of steps) {
      if (step === "history") await act(async () => history.resolve(HISTORY_AFTER_RETURN));
      if (step === "late 404") await act(async () => before.resolve(NOT_FOUND));
      if (step === "opened again") {
        await reopenProductLaunch();
        await waitFor(() =>
          expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(3),
        );
      }
    }
    await waitFor(() =>
      expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written before the suspension"]),
    );
    const sent = api.bodies.filter((body) => body && typeof body === "object" && "text" in body).at(-1);
    expect(sent).toMatchObject({ text: "Written before the suspension", openedAtSeq: 3 });
    await act(async () => written.resolve(answerAsTheApi(sent, 6)));

    await waitFor(() => expect(screen.queryByText("Written before the suspension")).toBeNull());
    expect(screen.queryByText("Draft before the suspension")).toBeNull();
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(screen.queryByText(/Not sent/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  },
);

/** The body of the last message sent. */
const lastPosted = (bodies: unknown[]) =>
  bodies.filter((body) => body && typeof body === "object" && "text" in body).at(-1);

const UNAVAILABLE = {
  status: 503,
  body: { type: "about:blank", title: "Service unavailable", status: 503, code: "unavailable" },
};
type Reply = { status: number; body: unknown };
/** After the refusal, the order of what is left: the old reading's 404, the new opening's history, the stored reply. */
type Then = "404 of the old reading" | "history of the new opening" | "reply to the new message";
const THEN: Then[] = ["404 of the old reading", "history of the new opening", "reply to the new message"];
function orders<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => orders(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));
}
/**
 * How the Room's reading after the refusal goes: it answers; it fails once and the next send reads again; or it is held
 * through another suspension and answers 404 once access is back and the Room opened again, in every order.
 */
type RoomReading = "answers" | "fails once" | "answers 404 after the Room opened again";
const READINGS: Array<{ reading: RoomReading; afterwards: Then[] }> = [
  { reading: "answers", afterwards: [] },
  { reading: "fails once", afterwards: [] },
  ...orders(THEN).map((afterwards) => ({ reading: "answers 404 after the Room opened again" as const, afterwards })),
];
const BEFORE_THE_REFUSAL = [
  ["history", "late 404"],
  ["late 404", "history"],
] as const;
/**
 * A draft is sent, the Room opens again with access and "Written before the suspension" is written while its history
 * is on its way; the grant is taken and given back, and the API refuses that message as written before the suspension.
 */
async function refuseWrittenBeforeTheSuspension(
  api: { requests: string[]; bodies: unknown[] },
  steps: readonly ("history" | "late 404")[],
  replies: Record<"before" | "written" | "history", PromiseWithResolvers<Reply>>,
) {
  const composer = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(composer, { target: { value: "Draft before the suspension" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  expect(await screen.findByText("Draft before the suspension")).toBeVisible();
  await reopenProductLaunch();
  await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(2));
  const back = await screen.findByRole("textbox", { name: "Message" });
  fireEvent.change(back, { target: { value: "Written before the suspension" } });
  fireEvent.keyDown(back, { key: "Enter" });
  expect(await screen.findByText("Written before the suspension")).toBeVisible();
  for (const step of steps) {
    if (step === "history") await act(async () => replies.history.resolve(HISTORY_AFTER_RETURN));
    if (step === "late 404") await act(async () => replies.before.resolve(NOT_FOUND));
  }
  await waitFor(() =>
    expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written before the suspension"]),
  );
  await act(async () => replies.written.resolve(answerAsTheApi(lastPosted(api.bodies), 6)));
  await waitFor(() => expect(screen.queryByText("Written before the suspension")).toBeNull());
}

// fails if: after the API refuses a message written before a suspension, the next message still goes with the opening
// read before it, so it is refused too and disappears (the 1st round of the review of #378); a reading that failed is
// never asked again, so the next message is never sent; or the late 404 of a reading of an opening that is no longer
// the current one drops what was written in the current one (the 2nd round): in any order, the new message is sent (#365)
it.each(
  BEFORE_THE_REFUSAL.flatMap((before) =>
    READINGS.map(
      ({ reading, afterwards }) =>
        [before.join(" → "), reading, afterwards.join(" → ") || "-", before, reading, afterwards] as const,
    ),
  ),
)(
  "after a message written before a suspension is refused (%s), and the Room's reading %s (%s), one written after the return is sent",
  async (_before, _reading, _afterwards, steps, reading, afterwards) => {
    const before = Promise.withResolvers<Reply>();
    const written = Promise.withResolvers<Reply>();
    const afterTheReturn = Promise.withResolvers<Reply>();
    const history = Promise.withResolvers<Reply>();
    const readAgain = Promise.withResolvers<Reply>();
    const newOpening = Promise.withResolvers<Reply>();
    const readings: Record<RoomReading, Array<Reply | Promise<Reply>>> = {
      answers: [openedAt(5)],
      "fails once": [UNAVAILABLE, openedAt(5)],
      "answers 404 after the Room opened again": [readAgain.promise, openedAt(5)],
    };
    const { api } = renderApp(
      {
        "/api/me": AS_MEMBER,
        "/api/rooms": [ROOMS, ROOMS, ROOMS, ROOMS, ROOMS, ROOMS],
        [`/api/rooms/${ROOM_A.id}`]: [openedAt(2), openedAt(3), ...readings[reading]],
        [`/api/rooms/${ROOM_A.id}/events`]: [
          { status: 200, body: { events: [], lastSeq: 2 } },
          history.promise,
          newOpening.promise,
        ],
        [`/api/rooms/${ROOM_B.id}`]: [roomDetail(ROOM_B), roomDetail(ROOM_B)],
        [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
        [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, written.promise, afterTheReturn.promise],
      },
      `/rooms/${ROOM_A.id}`,
    );
    const roomReads = () => api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}`).length;
    await refuseWrittenBeforeTheSuspension(api, steps, { before, written, history });
    await waitFor(() => expect(roomReads()).toBe(3));
    if (reading === "answers 404 after the Room opened again") {
      // The reading is held through another suspension; access comes back and the Room opens again before it answers.
      await reopenProductLaunch();
      await waitFor(() => expect(roomReads()).toBe(4));
    }

    // Written once the API said the person was suspended since the opening: access is back by then.
    const again = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(again, { target: { value: "Written after the return" } });
    fireEvent.keyDown(again, { key: "Enter" });
    await waitFor(() => expect(postedTexts(api.bodies).at(-1)).toBe("Written after the return"));
    expect(lastPosted(api.bodies)).toMatchObject({ text: "Written after the return", openedAtSeq: 5 });
    const replied = answerAsTheApi(lastPosted(api.bodies), 6);
    let stored = false;
    for (const step of afterwards.length > 0 ? afterwards : (["reply to the new message"] as const)) {
      if (step === "404 of the old reading") {
        await act(async () => readAgain.resolve(NOT_FOUND));
        // Still on its way, it shows as sending: the old reading's 404 takes nothing of the current opening.
        if (!stored) expect(screen.getByText("Written after the return")).toBeVisible();
      }
      if (step === "history of the new opening") {
        // A history read after the reply has the new message in it.
        const events = stored ? [replied.body] : [];
        await act(async () => newOpening.resolve({ status: 200, body: { events, lastSeq: stored ? 6 : 5 } }));
      }
      if (step === "reply to the new message") {
        await act(async () => afterTheReturn.resolve(replied));
        stored = true;
      }
    }

    expect(await screen.findByText("Written after the return")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
    expect(screen.queryByText(/Not sent/)).toBeNull();
    expect(screen.queryByRole("heading", { level: 2, name: "Room not found" })).toBeNull();
    expect(postedTexts(api.bodies)).toEqual([
      "Draft before the suspension",
      "Written before the suspension",
      "Written after the return",
    ]);
  },
);

// fails if: when the Room's reading after the refusal answers 404 while it is still the current opening, what was
// written waiting for it stays in the tab, to show again when the Room opens once more (#310, #365)
it("a 404 to the Room's reading after a refusal drops what was written waiting for it, and it does not show again", async () => {
  const before = Promise.withResolvers<Reply>();
  const written = Promise.withResolvers<Reply>();
  const history = Promise.withResolvers<Reply>();
  const readAgain = Promise.withResolvers<Reply>();
  const { api } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, ROOMS, ROOMS, ROOMS, ROOMS],
      [`/api/rooms/${ROOM_A.id}`]: [openedAt(2), openedAt(3), readAgain.promise, openedAt(5)],
      [`/api/rooms/${ROOM_A.id}/events`]: [
        { status: 200, body: { events: [], lastSeq: 2 } },
        history.promise,
        { status: 200, body: { events: [], lastSeq: 5 } },
      ],
      [`/api/rooms/${ROOM_B.id}`]: [roomDetail(ROOM_B), roomDetail(ROOM_B)],
      [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`POST /api/rooms/${ROOM_A.id}/messages`]: [before.promise, written.promise],
    },
    `/rooms/${ROOM_A.id}`,
  );
  await refuseWrittenBeforeTheSuspension(api, ["history", "late 404"], { before, written, history });
  const again = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(again, { target: { value: "Written while the Room is read again" } });
  fireEvent.keyDown(again, { key: "Enter" });
  expect(await screen.findByText("Written while the Room is read again")).toBeVisible();

  await act(async () => readAgain.resolve(NOT_FOUND));
  expectRoomNotFound(await screen.findByRole("heading", { name: "Room not found" }));
  // Access comes back and the person opens the Room's address again.
  act(() => window.history.pushState(null, "", `/rooms/${ROOM_B.id}`));
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  act(() => window.history.pushState(null, "", `/rooms/${ROOM_A.id}`));
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(3));
  expect(screen.queryByText("Written while the Room is read again")).toBeNull();
  expect(postedTexts(api.bodies)).toEqual(["Draft before the suspension", "Written before the suspension"]);
});

const UNAUTHORIZED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
/**
 * #397: a message written in the first opening is lost with the connection, sent again once the Room opened again and
 * refused as written before a suspension; the Room's reading asked then is held. The message is of the older opening,
 * so that reading opens no period: it is still the current one until something newer starts.
 */
async function holdAReadingThatOpensNoPeriod() {
  const lost = Promise.withResolvers<Reply>();
  const b = Promise.withResolvers<Reply>();
  const c = Promise.withResolvers<Reply>();
  const d = Promise.withResolvers<Reply>();
  // A network failure is an Error the fake API throws.
  const r1 = Promise.withResolvers<Reply | Error>();
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": [ROOMS, ROOMS, ROOMS, ROOMS, ROOMS, ROOMS],
      [`/api/rooms/${ROOM_A.id}`]: [openedAt(2), openedAt(3), r1.promise, openedAt(5)],
      [`/api/rooms/${ROOM_A.id}/events`]: [{ status: 200, body: { events: [], lastSeq: 2 } }, HISTORY_AFTER_RETURN],
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
      [`POST /api/rooms/${ROOM_A.id}/messages`]: [lost.promise, b.promise, c.promise, d.promise],
    },
    `/rooms/${ROOM_A.id}`,
  );
  const roomReads = () => api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}`).length;
  const write = async (text: string) => {
    const composer = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(composer, { target: { value: text } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(await screen.findByText(text)).toBeVisible();
  };
  // B is written in the first opening, and its request is lost with the connection.
  await write("Message B");
  await waitFor(() => expect(postedTexts(api.bodies)).toEqual(["Message B"]));
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  act(() => live.latest().drop());
  await reopenProductLaunch();
  await waitFor(() => expect(api.requests.filter((r) => r === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(2));
  // Back, the connection sends B again from this opening; it is refused, and its reading (R1) is held: B is of the
  // older opening, so R1 opens no period.
  act(() => live.latest().emit("ready", { rooms: [] }));
  await waitFor(() => expect(postedTexts(api.bodies)).toEqual(["Message B", "Message B"]));
  await act(async () => b.resolve(answerAsTheApi(lastPosted(api.bodies), 6)));
  await waitFor(() => expect(roomReads()).toBe(3));
  /** The grant is taken and given back: C, of the current opening, is refused and opens a newer period, read as R2. */
  const startANewerPeriod = async () => {
    await write("Message C");
    await waitFor(() => expect(postedTexts(api.bodies).at(-1)).toBe("Message C"));
    await act(async () => c.resolve(answerAsTheApi(lastPosted(api.bodies), 6)));
    await waitFor(() => expect(roomReads()).toBe(4));
    await write("Message D");
    await waitFor(() => expect(postedTexts(api.bodies).at(-1)).toBe("Message D"));
    expect(lastPosted(api.bodies)).toMatchObject({ text: "Message D", openedAtSeq: 5 });
    await act(async () => d.resolve(answerAsTheApi(lastPosted(api.bodies), 6)));
    await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
    expect(screen.getByText("Message D")).toBeVisible();
  };
  return { r1, startANewerPeriod };
}

const LATE_ANSWERS = [
  ["404", NOT_FOUND],
  ["401", UNAUTHORIZED],
  ["503", UNAVAILABLE],
  ["a network failure", new TypeError("Failed to fetch")],
  ["the Room", openedAt(5)],
] as const;
// fails if: the late answer of a reading asked after the refusal of a message of an older opening, which opened no
// period, changes the view once a newer period started: a 404 swaps the Room for "Room not found", hiding a message
// already sent in it (#397; the 3rd round of the review of #378), and a 401 signs the person out (the 1st round of #444)
it.each(LATE_ANSWERS)(
  "a late %s to a reading that opened no period changes nothing after a newer period started",
  async (_answer, reply) => {
    const { r1, startANewerPeriod } = await holdAReadingThatOpensNoPeriod();
    await startANewerPeriod();

    await act(async () => r1.resolve(reply));

    expect(screen.queryByRole("heading", { name: "Room not found" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Welcome to Agora" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
    expect(screen.getByText("Message D")).toBeVisible();
  },
);

// fails if: a 401 to a reading of the Room that closed meanwhile signs the person out of the Room they opened next
// (the 1st round of the review of #444)
it("a late 401 to a reading of a Room no longer open does not sign the person out", async () => {
  const { r1 } = await holdAReadingThatOpensNoPeriod();
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Design team" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();

  await act(async () => r1.resolve(UNAUTHORIZED));

  expect(screen.queryByRole("heading", { name: "Welcome to Agora" })).toBeNull();
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
});

// fails if: a reading that opened no period is never taken as current, so its 404 while no newer period started leaves
// the Room open to someone without access, or its 401 leaves them signed in (the 1st round of the review of #444)
it("a 404 to a reading that opened no period, while it is still current, ends the Room", async () => {
  const { r1 } = await holdAReadingThatOpensNoPeriod();

  await act(async () => r1.resolve(NOT_FOUND));

  expectRoomNotFound(await screen.findByRole("heading", { name: "Room not found" }));
});

// fails if: the same as above, for a 401 (the 1st round of the review of #444)
it("a 401 to a reading that opened no period, while it is still current, signs the person out", async () => {
  const { r1 } = await holdAReadingThatOpensNoPeriod();

  await act(async () => r1.resolve(UNAUTHORIZED));

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: choosing a Room in the list does not open it, or the address does not change to the Room's
it("choosing a Room opens its empty conversation with the name in the header and the composer ready", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });

  fireEvent.click(await screen.findByRole("link", { name: "Design team" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}/events`));
  expectEmptyRoom("Design team");
  expect(screen.getByRole("link", { name: "Design team" })).toHaveAttribute("aria-current", "page");
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
  expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`);
});

// fails if: switching Rooms takes the header or the composer off the screen while the Room is read, leaves the name of
// the Room before, or lets the person write in a Room not read yet (#471)
it("the header and the composer stay when switching Rooms, while the Room is read", async () => {
  const detail = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_B.id}`]: detail.promise,
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();

  fireEvent.click(screen.getByRole("link", { name: "Design team" }));

  // On screen in their places, but out of reach until the Room is read.
  expect(screen.getByRole("heading", { level: 1, name: "Design team", hidden: true })).toBeVisible();
  expect(document.querySelector('[data-slot="composer"]')).toHaveTextContent("Message Design team…");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.getByRole("button", { description: "Open Room details", hidden: true })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  detail.resolve(roomDetail(ROOM_B));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  // The shell goes with the reading, and nothing titles the page Work beside the Room.
  expect(document.querySelector("[inert]")).toBeNull();
  expect(screen.queryByRole("heading", { level: 1, name: "Work", hidden: true })).toBeNull();
});

// fails if: choosing a Room from the staged chat loses its loading header, composer place or remembered entry
it("choosing a Room from the chat home keeps its opening and remembers the shared Room", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "true");
  const detail = Promise.withResolvers<{ status: number; body: unknown }>();
  const key = `agora:last-room:${WORKSPACE.id}:${USER.id}`;
  localStorage.setItem(key, ROOM_B.id);
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    "/api/conversations": { status: 200, body: { conversations: [] } },
    [`/api/rooms/${ROOM_A.id}`]: detail.promise,
    [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  });
  try {
    await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
    fireEvent.click(await within(sidebar()).findByRole("link", { name: "Product launch" }));
    expect(screen.getByRole("heading", { level: 1, name: "Product launch", hidden: true })).toBeVisible();
    expect(document.querySelector('[data-slot="composer"]')).toHaveTextContent("Message Product launch…");
    expect(screen.getByRole("button", { description: "Open Room details", hidden: true })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await act(async () => detail.resolve(roomDetail(ROOM_A)));
    await screen.findByRole("textbox", { name: "Message" });
    expect(localStorage.getItem(key)).toBe("room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1");
  } finally {
    await act(async () => detail.resolve(roomDetail(ROOM_A)));
  }
});

// fails if: the shell of a Room the list does not know names it or offers its composer, or a Room not found says
// anything about it (#471)
it("the address of a Room the list does not know waits without a name nor a composer, then says it was not found", async () => {
  const detail = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_NEW.id}`]: detail.promise,
      [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_NEW.id}`,
  );
  await screen.findByRole("link", { name: "Design team" });

  expect(document.querySelector("[inert] h1")?.textContent).toBe("");
  expect(document.querySelector('[data-slot="composer"]')).toBeNull();
  detail.resolve(NOT_FOUND);
  expectRoomNotFound(await screen.findByRole("heading", { name: "Room not found" }));
  expect(document.querySelector("[inert]")).toBeNull();
});

// fails if: a page of Library is titled Work too, beside its own title (#471)
it("a page of Library has its own title alone", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": ROOMS, "/api/library/tools": { status: 200, body: { tools: [] } } },
    "/library/tools",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 1, name: "Work", hidden: true })).toBeNull();
});

// fails if: the wait for a Room is counted from when its conversation mounts instead of the click, or a quick one
// shows a skeleton (#471, the founder's rule of #111)
it("switching Rooms shows the message skeleton one second after the click, and nothing before", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const detail = Promise.withResolvers<{ status: number; body: unknown }>();
  const events = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_B.id}`]: detail.promise,
      [`/api/rooms/${ROOM_B.id}/events`]: events.promise,
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  // Long after the page opened, so only a second counted from the click passes the test.
  await act(() => vi.advanceTimersByTimeAsync(2_000));

  fireEvent.click(screen.getByRole("link", { name: "Design team" }));
  await act(() => vi.advanceTimersByTimeAsync(300));
  detail.resolve(roomDetail(ROOM_B));
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(500));

  expect(screen.getByRole("status", { name: "Loading messages" })).toBeInTheDocument();
  events.resolve(NO_EVENTS);
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull());
  vi.useRealTimers();
});

// fails if: reloading the page at a Room's address does not open the same Room
it("opening the address of a Room opens that Room", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_A.id}/events`));
  expectEmptyRoom("Product launch");
});

// fails if: the address of a Room the person cannot see shows anything about it
it("the address of a Room the person is not a member of says it was not found", async () => {
  const hidden = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c9";
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS, [`/api/rooms/${hidden}`]: NOT_FOUND }, `/rooms/${hidden}`);

  expectRoomNotFound(await screen.findByRole("heading", { name: "Room not found" }));
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

// fails if: a malformed escape in the address throws while rendering and takes Work down with it
it.each(["/rooms/%", "/rooms/%E0%A4%A"])("the malformed address %s says the Room was not found", async (path) => {
  const { api } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS }, path);

  expectRoomNotFound(await screen.findByRole("heading", { name: "Room not found" }));
  expect(await screen.findByRole("link", { name: "Product launch" })).toBeVisible();
  expect(api.requests.some((request) => request.startsWith("GET /api/rooms/"))).toBe(false);
  expect(writes(api.requests)).toEqual([]);
});
// fails if: a person with no Rooms sees a blank Work, or has no way to start one from there
it("with no Rooms, Work says so in the center and in the sidebar, and New room there opens the dialog", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });

  expect(await screen.findByRole("heading", { level: 2, name: "No Rooms yet" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
  expect(
    screen.getByText(
      "Rooms are where people and agents work on one topic together. Start one, or ask a Room admin to add you.",
    ),
  ).toBeVisible();
  expect(within(sidebar()).getByText("No Rooms yet")).toBeVisible();
  expect(screen.queryByText("Choose a Room")).toBeNull();

  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "New room" }));

  expect(await screen.findByRole("dialog", { name: "New room" })).toBeVisible();
});

// fails if: someone who never opened a Room sees a blank center instead of being asked to choose one
it("on a first visit with Rooms, Work asks to choose a Room and offers New room", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS });

  expect(await screen.findByRole("heading", { level: 2, name: "Choose a Room" })).toBeVisible();
  expect(screen.getByText("Pick a Room from the list to continue, or start a new one.")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "New room" }));
  expect(await screen.findByRole("dialog", { name: "New room" })).toBeVisible();
});

// fails if: coming back to Work does not reopen the Room the person had open
it("coming back to Work opens the last Room opened", async () => {
  const routes = {
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  };
  renderApp(routes, `/rooms/${ROOM_B.id}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  cleanup();

  const { api } = renderApp(routes, "/");

  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
  expect(screen.queryByText("Choose a Room")).toBeNull();
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}/events`));
});

// fails if: Work reopens a remembered Room whose own reading no longer includes the person.
it("a last Room the person is no longer in is not reopened", async () => {
  const left = {
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_NEW.id}`]: roomDetail(ROOM_NEW),
    [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
  };
  renderApp(left, `/rooms/${ROOM_NEW.id}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Launch plan" })).toBeVisible();
  cleanup();

  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_NEW.id}`]: { status: 200, body: { ...ROOM_NEW, members: [] } },
      [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
    },
    "/",
  );

  expect(await screen.findByRole("heading", { level: 2, name: "Choose a Room" })).toBeVisible();
  expect(wasRead(api.requests, `/api/rooms/${ROOM_NEW.id}`)).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

// fails if: a person removed while the Room is open keeps the conversation on screen or the Room in the list
it("a person removed while the Room is open sees Room not found, and the Room leaves the list", async () => {
  const { api, live } = renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "not_a_member" }));

  expectRoomNotFound(await screen.findByRole("heading", { level: 2, name: "Room not found" }));
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).toBeVisible();
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a removal that lands between reading the Room and reading its history leaves the Room open and listed
it("a person removed before the history loads sees Room not found, and the Room leaves the list", async () => {
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NOT_FOUND,
    },
    `/rooms/${ROOM_A.id}`,
  );

  expectRoomNotFound(await screen.findByRole("heading", { level: 2, name: "Room not found" }));
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).toBeVisible();
});

// fails if: the sidebar keeps the old name of a Room renamed while it is open (#115)
it("renaming the open Room shows the new name in the sidebar at once", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`PATCH /api/rooms/${ROOM_A.id}`]: {
        status: 201,
        body: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
          type: "room.renamed",
          author: { type: "user", id: SIGNED_IN.body.user.id },
          payload: { name: "Launch v2" },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Product launch" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Rename Room" }));

  fireEvent.change(within(panel).getByRole("textbox", { name: "Room name" }), { target: { value: "Launch v2" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(within(panel).queryByRole("textbox", { name: "Room name" })).toBeNull());

  expect(await within(sidebar()).findByRole("link", { name: "Launch v2" })).toHaveAttribute("aria-current", "page");
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
});

// fails if: a new Room key leaves the previous conversation or its error visible while waiting
it.each(["loaded", "failed"])("a Room key change clears the previous %s result while waiting", async (previous) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: previous === "loaded" ? roomDetail(ROOM_A) : { status: 503, body: {} },
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_A.id}/runs/attention`]: { status: 200, body: { runs: [] } },
      [`/api/rooms/${ROOM_B.id}`]: held.promise,
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_B.id}/runs/attention`]: { status: 200, body: { runs: [] } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  if (previous === "loaded") await screen.findByRole("textbox", { name: "Message" });
  else await screen.findByRole("alert");
  fireEvent.click(within(sidebar()).getByRole("link", { name: "Design team" }));
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`));
  expect(screen.queryByRole("heading", { name: "Product launch" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // #471: the shell of the Room chosen, with the name the list knows, stands in while it is read.
  expect(screen.getByRole("heading", { level: 1, name: "Design team", hidden: true })).toBeVisible();
  await act(async () => held.resolve(roomDetail(ROOM_B)));
  await screen.findByRole("heading", { name: "Design team" });
});

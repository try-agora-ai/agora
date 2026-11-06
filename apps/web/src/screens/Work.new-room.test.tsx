import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  NO_EVENTS,
  NO_ROOMS,
  ROOM_NEW,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
} from "../testing/render-app.tsx";

const nameField = () => screen.getByRole("textbox", { name: "Name" });
/** Waits for Work's home, so the sidebar's button is there, then opens New room from it. */
async function openNewRoomFromEmptyWork() {
  await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "New Room" }));
  return screen.findByRole("dialog", { name: "New room" });
}

// The Room Work opens never answers, so it stays loading: these tests stop at Work. An open Room is the heaviest render
// of this file and, mounted in every test, made them time out under load (#187); what it shows after a creation is
// proven once, in the last test, and the rest in RoomView's own tests.
const NEVER_ANSWERED = new Promise<never>(() => undefined);

// fails if: a created Room is not put first in the sidebar as the current one, or its address is not opened
it("New room creates the Room, puts it first in the sidebar as the current one and opens its address", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    "POST /api/rooms": { status: 201, body: ROOM_NEW },
    [`/api/rooms/${ROOM_NEW.id}`]: NEVER_ANSWERED,
  });

  await screen.findByRole("link", { name: "Product launch" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "New Room" }));
  const dialog = await screen.findByRole("dialog", { name: "New room" });
  fireEvent.change(nameField(), { target: { value: " Launch plan " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

  // While the dialog is open the rest of the page is hidden from the queries.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const rooms = within(screen.getByRole("list", { name: "Rooms" }));
  expect(rooms.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Launch plan",
    "Product launch",
    "Design team",
  ]);
  expect(rooms.getByRole("link", { name: "Launch plan" })).toHaveAttribute("aria-current", "page");
  expect(api.bodies).toEqual([{ name: " Launch plan " }]);
  expect(window.location.pathname).toBe(`/rooms/${ROOM_NEW.id}`);
  // #474: the shell has the new Room in its list without reading it again.
  expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(1);
  expect(api.requests).toContain(`GET /api/rooms/${ROOM_NEW.id}`);
});

// fails if: a failed creation closes the dialog or loses the name, or the retry is not possible
it.each([
  {
    name: "an error from the API",
    reply: {
      status: 500,
      body: { type: "about:blank", title: "Internal server error", status: 500, code: "internal_error" },
    },
  },
  { name: "the API down", reply: new TypeError("Failed to fetch") },
])(
  "a creation that fails with $name keeps the dialog and the name, and the retry creates the Room",
  async ({ reply }) => {
    const { api } = renderApp({
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "POST /api/rooms": [reply, { status: 201, body: ROOM_NEW }],
      [`/api/rooms/${ROOM_NEW.id}`]: NEVER_ANSWERED,
    });
    const dialog = await openNewRoomFromEmptyWork();
    fireEvent.change(nameField(), { target: { value: "Launch plan" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Couldn't create the Room. Try again; your text is kept.",
    );
    expect(nameField()).toHaveValue("Launch plan");
    expect(screen.queryByRole("link", { name: "Launch plan" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(sidebar()).getByRole("link", { name: "Launch plan" })).toHaveAttribute("aria-current", "page");
    expect(api.bodies).toEqual([{ name: "Launch plan" }, { name: "Launch plan" }]);
  },
);

// fails if: a refusal from the API is not shown, or the dialog loses the name
it("a name the API refuses shows the API's message in the dialog and keeps the name", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "POST /api/rooms": {
      status: 400,
      body: {
        type: "about:blank",
        title: "Invalid request",
        status: 400,
        code: "validation_failed",
        detail: "name: Use at most 80 characters for the Room name.",
      },
    },
  });
  const dialog = await openNewRoomFromEmptyWork();
  fireEvent.change(nameField(), { target: { value: "Launch plan" } });

  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Use at most 80 characters for the Room name.");
  expect(nameField()).toHaveValue("Launch plan");
});

// fails if: a list of Rooms that answers after the creation drops the Room just created from the sidebar
it("a Room created while the list is still loading stays in the sidebar when the older list arrives", async () => {
  const { promise: list, resolve: answerList } = Promise.withResolvers<typeof NO_ROOMS>();
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": list,
    "POST /api/rooms": { status: 201, body: ROOM_NEW },
    [`/api/rooms/${ROOM_NEW.id}`]: NEVER_ANSWERED,
  });
  fireEvent.click(
    await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("button", { name: "New Room" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "New room" });
  fireEvent.change(nameField(), { target: { value: "Launch plan" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await act(async () => {
    answerList(NO_ROOMS);
    // One task, so the fake fetch, the contract check and the state update of the older list all run first.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const rooms = within(screen.getByRole("list", { name: "Rooms" }));
  expect(rooms.queryAllByRole("link").map((link) => link.textContent)).toEqual(["Launch plan"]);
  expect(within(sidebar()).queryByText("No Rooms yet")).toBeNull();
});

// fails if: the Room New room creates does not open, or its composer does not take the focus
it("the Room New room creates opens empty, with the composer ready to write in", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "POST /api/rooms": { status: 201, body: ROOM_NEW },
    [`/api/rooms/${ROOM_NEW.id}`]: roomDetail(ROOM_NEW),
    [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
  });
  const dialog = await openNewRoomFromEmptyWork();
  fireEvent.change(nameField(), { target: { value: "Launch plan" } });

  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Launch plan" })).toBeVisible();
  expect(await screen.findByText("This is the start of Launch plan")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

// fails if: the dialog, closing after its exit animation, takes the focus from the composer back to New room (#451)
it("the composer keeps the focus when the dialog of New room finishes closing after the Room opened", async () => {
  // The browser's order: the Tailwind exit animation keeps the dialog in the page while the Room opens and its composer
  // takes the focus, and the dialog gives the focus back only when the animation ends. jsdom runs no animation, so the
  // names stand in for it and the test ends it.
  const animations = document.head.appendChild(document.createElement("style"));
  animations.textContent = `[role="dialog"][data-state="open"] { animation-name: enter; }
[role="dialog"][data-state="closed"] { animation-name: exit; }`;
  // Radix keeps the dialog's computed style and reads it again as the dialog closes. A browser's is live; jsdom's is a
  // copy taken once, which still says "enter", so Radix would remove the dialog at once. Read live, as the browser does.
  const computed = window.getComputedStyle.bind(window);
  const liveStyle = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
    element.getAttribute("role") === "dialog"
      ? new Proxy(computed(element, pseudo), {
          get: (_, key) => {
            const style = computed(element, pseudo);
            const value = Reflect.get(style, key);
            return typeof value === "function" ? value.bind(style) : value;
          },
        })
      : computed(element, pseudo),
  );
  try {
    renderApp({
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "POST /api/rooms": { status: 201, body: ROOM_NEW },
      [`/api/rooms/${ROOM_NEW.id}`]: roomDetail(ROOM_NEW),
      [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
    });
    // The sidebar's button stays in the page after the Room opens, so a late give-back would land on it. A click in the
    // browser focuses the button; fireEvent does not.
    await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
    const opener = within(sidebar()).getByRole("button", { name: "New Room" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "New room" });
    fireEvent.change(nameField(), { target: { value: "Launch plan" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));
    // The dialog is still in the page, closing, so the rest of the page is still hidden from the queries.
    await screen.findByRole("heading", { level: 1, name: "Launch plan", hidden: true });
    const composer = await screen.findByRole("textbox", { name: "Message", hidden: true });
    await waitFor(() => expect(composer).toHaveFocus());
    expect(dialog).toHaveAttribute("data-state", "closed");

    // jsdom has no AnimationEvent, so fireEvent.animationEnd would drop the name Radix checks.
    fireEvent(dialog, Object.assign(new Event("animationend"), { animationName: "exit" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    // Radix gives the focus back one task after the dialog leaves the page.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(composer).toHaveFocus();
  } finally {
    liveStyle.mockRestore();
    animations.remove();
  }
});

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import App from "./App.tsx";
import { createApiClient } from "./lib/api.ts";
import { fakeApiFetch } from "./testing/fake-api.ts";

const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const WORKSPACE = { id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Acme", slug: "acme-1a2b3c" };
const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const SIGNED_IN = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } };
const NO_ROOMS = { status: 200, body: { rooms: [] } };
const FIRST_ACCESS = { status: 200, body: { user: USER, workspace: null } };

function renderApp(routes: Parameters<typeof fakeApiFetch>[0], path = "/") {
  const api = fakeApiFetch(routes);
  const visited: string[] = [];
  const url = new URL(path, "http://web.test");
  render(
    <App
      client={createApiClient({ fetch: api.fetch })}
      location={{ pathname: url.pathname, search: url.search }}
      navigate={(to) => visited.push(to)}
    />,
  );
  return { api, visited };
}

const noCredentialFields = () => {
  expect(document.querySelectorAll('input[type="password"], input[type="email"]')).toHaveLength(0);
  expect(screen.queryByLabelText(/email|password/i)).toBeNull();
};

// fails if: a person without a session does not see the sign-in page with both providers and no credential field
it("without a session shows the sign-in page with Google and Microsoft, and asks for no email or password", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  expect(await screen.findByRole("heading", { name: "Agora" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  noCredentialFields();
});

// fails if: the buttons do not start the login with the provider, or lose the page the person was opening
it.each([
  { button: "Continue with Google", provider: "google" },
  { button: "Continue with Microsoft", provider: "microsoft" },
])("$button starts the login and asks to come back to the page that was being opened", async ({ button, provider }) => {
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED }, "/rooms/42?tab=files");

  fireEvent.click(await screen.findByRole("button", { name: button }));

  expect(visited).toEqual([`/api/auth/sign-in/${provider}?returnTo=${encodeURIComponent("/rooms/42?tab=files")}`]);
});

// fails if: coming back from a failed login shows nothing, or the sign-in page itself becomes the page to return to
it.each([
  { error: "access_denied", message: "Sign-in was cancelled. Choose an account to continue." },
  { error: "rate_limited", message: "Too many sign-in attempts. Wait a minute and try again." },
  { error: "invalid_code", message: "Sign-in didn't finish. Try again." },
])("back from the provider with error=$error, says so on the sign-in page", async ({ error, message }) => {
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED }, `/sign-in?error=${error}`);

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(visited).toEqual(["/api/auth/sign-in/google?returnTo=%2F"]);
});

// fails if: a signed-in person does not land on Work in their workspace
it("with a session and a workspace shows Work with the workspace and the person", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });

  expect(await screen.findByText("Acme")).toBeVisible();
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  expect(screen.getByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
  noCredentialFields();
});

// fails if: the first access does not offer to create the workspace, or creating it does not lead to its home
it("on the first access asks for the workspace name, creates it and shows its home", async () => {
  const { api } = renderApp({
    "/api/me": [FIRST_ACCESS, SIGNED_IN],
    "POST /api/workspaces": { status: 201, body: WORKSPACE },
    "/api/rooms": NO_ROOMS,
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "  Acme  " } });
  noCredentialFields();
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByText("Acme")).toBeVisible();
  expect(api.bodies).toEqual([{ name: "  Acme  " }]);
});

// fails if: a blank name is sent to the API, or the person is not told what to fix
it("a blank workspace name is refused on the page with a clear message, without calling the API", async () => {
  const { api } = renderApp({ "/api/me": FIRST_ACCESS });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name for the workspace.");
  expect(api.requests).toEqual(["GET /api/me"]);
});

// fails if: a refusal from the API is swallowed instead of shown
it("a name the API refuses shows the API's message", async () => {
  renderApp({
    "/api/me": FIRST_ACCESS,
    "POST /api/workspaces": {
      status: 400,
      body: {
        type: "about:blank",
        title: "Invalid request",
        status: 400,
        code: "validation_failed",
        detail: "name: Use at most 80 characters for the workspace name.",
      },
    },
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Use at most 80 characters for the workspace name.");
});

// fails if: signing out does not end the session on the server, or leaves the home on screen
it("Sign out ends the session on the server and shows the sign-in page", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "POST /api/auth/sign-out": { status: 200, body: { success: true } },
  });
  // The button shows before Work's effect asks for the Rooms; on a slow runner the click would otherwise go first.
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

  expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeVisible();
  expect(screen.queryByText("Acme")).toBeNull();
  expect(api.requests).toEqual(["GET /api/me", "GET /api/rooms", "POST /api/auth/sign-out"]);
});

// fails if: a sign-out the API did not confirm shows the sign-in page as if the session had ended
it.each([
  {
    name: "an error from the API",
    reply: {
      status: 500,
      body: { type: "about:blank", title: "Internal server error", status: 500, code: "internal_error" },
    },
    message: "Could not sign out. Try again.",
  },
  { name: "the API down", reply: new TypeError("Failed to fetch"), message: "Could not reach the API." },
])("a sign-out that fails with $name keeps the home and says so", async ({ reply, message }) => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "POST /api/auth/sign-out": reply });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.getByText("Acme")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
});

// fails if: a session that expires while the page is open leaves the person on a broken screen
it("a session that expired before creating the workspace leads back to the sign-in page", async () => {
  renderApp({ "/api/me": FIRST_ACCESS, "POST /api/workspaces": UNAUTHENTICATED });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
});

// fails if: the page keeps loading forever when the API does not answer
it("with the API down, says it could not reach it", async () => {
  renderApp({ "/api/me": new TypeError("Failed to fetch") });

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the API.");
});

// fails if: a response outside the contract is shown as if it were valid
it("a response outside the contract is treated as an error, not displayed", async () => {
  renderApp({ "/api/me": { status: 200, body: { user: { name: "not the contract" } } } });

  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("The API answered in an unexpected format.")).toBeVisible();
  expect(screen.queryByText("not the contract")).toBeNull();
});

const ROOM_A = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
};
const ROOM_B = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2",
  name: "Design team",
  createdAt: "2026-10-01T10:00:00.000Z",
};
const ROOMS = { status: 200, body: { rooms: [ROOM_A, ROOM_B] } };
const roomDetail = (room: typeof ROOM_A) => ({
  status: 200,
  body: { ...room, members: [{ userId: USER.id, name: USER.name, role: "admin" }] },
});
const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
const NO_EVENTS = { status: 200, body: { events: [], lastSeq: 0 } };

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
  expect(api.requests).toEqual(["GET /api/me", "GET /api/rooms"]);
});

const ROOM_NEW = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c3",
  name: "Launch plan",
  createdAt: "2026-10-03T10:00:00.000Z",
};
const nameField = () => screen.getByRole("textbox", { name: "Name" });
const sidebar = () => screen.getByRole("navigation", { name: "Sidebar" });
/** Waits for Work to say it has no Rooms, so the button is there, then opens New room from the center. */
async function openNewRoomFromEmptyWork() {
  await screen.findByRole("heading", { level: 2, name: "No Rooms yet" });
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "New room" }));
  return screen.findByRole("dialog", { name: "New room" });
}

// fails if: a refused name loses what was typed, reaches the API, or a valid retry does not create and open the Room
it("New room refuses a blank name and one over 80 characters keeping the text, then creates the Room and opens it", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    "POST /api/rooms": { status: 201, body: ROOM_NEW },
    [`/api/rooms/${ROOM_NEW.id}`]: roomDetail(ROOM_NEW),
    [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
  });

  await screen.findByRole("link", { name: "Product launch" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "New room" }));
  const dialog = await screen.findByRole("dialog", { name: "New room" });

  fireEvent.change(nameField(), { target: { value: "   " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));
  expect(within(dialog).getByText("Enter a name for the Room.")).toBeVisible();
  expect(nameField()).toHaveValue("   ");
  expect(nameField()).toHaveAttribute("aria-invalid", "true");

  const tooLong = "A".repeat(81);
  fireEvent.change(nameField(), { target: { value: tooLong } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));
  expect(within(dialog).getByText("Use at most 80 characters for the Room name. (81/80)")).toBeVisible();
  expect(nameField()).toHaveValue(tooLong);
  expect(api.requests).not.toContain("POST /api/rooms");

  fireEvent.change(nameField(), { target: { value: " Launch plan " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create room" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Launch plan" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.bodies).toEqual([{ name: " Launch plan " }]);
  const rooms = within(screen.getByRole("list", { name: "Rooms" }));
  expect(rooms.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Launch plan",
    "Product launch",
    "Design team",
  ]);
  expect(rooms.getByRole("link", { name: "Launch plan" })).toHaveAttribute("aria-current", "page");
  expect(window.location.pathname).toBe(`/rooms/${ROOM_NEW.id}`);
  expect(await screen.findByText("This is the start of Launch plan")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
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

// fails if: Work tries to reopen a Room the person is no longer a member of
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

  const { api } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS }, "/");

  expect(await screen.findByRole("heading", { level: 2, name: "Choose a Room" })).toBeVisible();
  expect(api.requests).toEqual(["GET /api/me", "GET /api/rooms"]);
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
      [`/api/rooms/${ROOM_NEW.id}`]: roomDetail(ROOM_NEW),
      [`/api/rooms/${ROOM_NEW.id}/events`]: NO_EVENTS,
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

    expect(await screen.findByRole("heading", { level: 1, name: "Launch plan" })).toBeVisible();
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

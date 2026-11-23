import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NO_EVENTS,
  ROOM_A,
  ROOM_B,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
} from "@/testing/render-app.tsx";

// #1231: the composer keeps what the person wrote per workspace, person and Room, in this tab.

// The storage spies of a test stop with it, not at the end of the file.
afterEach(() => vi.restoreAllMocks());

const ROUTES = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
  [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
};
const DRAFT = "Half a thought about the launch";
const composer = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const type = async (text: string) => fireEvent.change(await composer(), { target: { value: text } });
const stored = () => Object.keys(window.sessionStorage).map((key) => window.sessionStorage.getItem(key));
const open = async (room: typeof ROOM_A) => {
  fireEvent.click(within(sidebar()).getByRole("link", { name: room.name }));
  await screen.findByRole("heading", { level: 1, name: room.name });
};
const invalid = {
  status: 400,
  body: { type: "about:blank", title: "Invalid request", status: 400, code: "validation_failed", detail: "No." },
};

/** Writes in Product launch and waits for the draft to be saved, then closes the tab as a reload would. */
async function writeAndLeave(routes: Parameters<typeof renderApp>[0] = ROUTES) {
  const app = renderApp(routes, `/rooms/${ROOM_A.id}`);
  await type(DRAFT);
  await waitFor(() => expect(stored()).toContain(DRAFT));
  app.unmount();
  return app;
}

// fails if: the Room's screen, made again on opening another Room, loses what was written in it
it("writing in a Room, opening another and coming back shows the text, and the other Room has none", async () => {
  renderApp(ROUTES, `/rooms/${ROOM_A.id}`);
  await type(DRAFT);

  await open(ROOM_B);
  expect(await composer()).toHaveValue("");

  await open(ROOM_A);
  expect(await composer()).toHaveValue(DRAFT);
});

// fails if: the draft lives only in memory, or comes back with the caret at its start
it("reloading the page in the Room shows the text with the caret at its end", async () => {
  await writeAndLeave();

  renderApp(ROUTES, `/rooms/${ROOM_A.id}`);

  const field = await composer();
  expect(field).toHaveValue(DRAFT);
  await waitFor(() => expect(field.selectionStart).toBe(DRAFT.length));
  expect(field.selectionEnd).toBe(DRAFT.length);
});

// fails if: the draft is kept by Room alone, and shows in another workspace or to another person of this browser
it.each([
  {
    name: "another workspace of the same person",
    me: {
      ...SIGNED_IN.body,
      workspace: { ...SIGNED_IN.body.workspace, id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
    },
  },
  {
    name: "another person",
    me: { ...SIGNED_IN.body, user: { ...USER, id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" } },
  },
])("the draft does not show in $name, at the same Room address", async ({ me }) => {
  await writeAndLeave();

  const member = { userId: me.user.id, name: me.user.name, role: "admin" };
  renderApp(
    {
      ...ROUTES,
      "/api/me": { status: 200, body: me },
      [`/api/rooms/${ROOM_A.id}`]: { status: 200, body: { ...roomDetail(ROOM_A).body, members: [member] } },
    },
    `/rooms/${ROOM_A.id}`,
  );

  expect(await composer()).toHaveValue("");
});

// fails if: a message sent keeps coming back as a draft
it("a sent message leaves no draft behind", async () => {
  const routes = {
    ...ROUTES,
    [`POST /api/rooms/${ROOM_A.id}/messages`]: {
      status: 201,
      body: {
        seq: 1,
        eventId: "evt_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
        type: "message.posted",
        author: { type: "user", id: USER.id },
        payload: { text: DRAFT },
        createdAt: "2026-10-02T10:00:00.000Z",
      },
    },
  };
  const app = renderApp(routes, `/rooms/${ROOM_A.id}`);
  await type(DRAFT);
  fireEvent.keyDown(await composer(), { key: "Enter" });
  await waitFor(() => expect(app.api.requests).toContain(`POST /api/rooms/${ROOM_A.id}/messages`));
  await waitFor(() => expect(stored()).not.toContain(DRAFT));
  app.unmount();

  renderApp(routes, `/rooms/${ROOM_A.id}`);

  expect(await composer()).toHaveValue("");
});

// fails if: a message the API refuses is lost from the draft, though the composer got it back
it("a message the API refuses stays in the composer and in the draft", async () => {
  const routes = { ...ROUTES, [`POST /api/rooms/${ROOM_A.id}/messages`]: invalid };
  const app = renderApp(routes, `/rooms/${ROOM_A.id}`);
  await type(DRAFT);
  fireEvent.keyDown(await composer(), { key: "Enter" });
  expect(await screen.findByRole("alert")).toHaveTextContent("No.");
  expect(await composer()).toHaveValue(DRAFT);
  await waitFor(() => expect(stored()).toContain(DRAFT));
  app.unmount();

  renderApp(routes, `/rooms/${ROOM_A.id}`);

  expect(await composer()).toHaveValue(DRAFT);
});

// fails if: a message the API refuses after its Room was closed is lost, though the composer that sent it is gone
it("a message refused after opening another Room comes back in its Room's composer", async () => {
  const answer = Promise.withResolvers<typeof invalid>();
  const app = renderApp(
    { ...ROUTES, [`POST /api/rooms/${ROOM_A.id}/messages`]: answer.promise },
    `/rooms/${ROOM_A.id}`,
  );
  await type(DRAFT);
  fireEvent.keyDown(await composer(), { key: "Enter" });
  await waitFor(() => expect(app.api.requests).toContain(`POST /api/rooms/${ROOM_A.id}/messages`));
  await open(ROOM_B);

  await act(async () => answer.resolve(invalid));
  await open(ROOM_A);

  expect(await composer()).toHaveValue(DRAFT);
});

// fails if: signing out leaves the person's drafts in this tab
it("signing out forgets the drafts kept in this tab", async () => {
  await writeAndLeave();
  renderApp({ ...ROUTES, "POST /api/auth/sign-out": { status: 200, body: { success: true } } }, `/rooms/${ROOM_A.id}`);
  expect(await composer()).toHaveValue(DRAFT);

  fireEvent.keyDown(screen.getByRole("button", { name: USER.name }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(stored()).not.toContain(DRAFT);
});

// fails if: a message refused after the tab signed out comes back as a draft for whoever signs in next in it
it("a message refused after signing out does not come back as a draft", async () => {
  const answer = Promise.withResolvers<typeof invalid>();
  const app = renderApp(
    {
      ...ROUTES,
      [`POST /api/rooms/${ROOM_A.id}/messages`]: answer.promise,
      "POST /api/auth/sign-out": { status: 200, body: { success: true } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await type(DRAFT);
  fireEvent.keyDown(await composer(), { key: "Enter" });
  await waitFor(() => expect(app.api.requests).toContain(`POST /api/rooms/${ROOM_A.id}/messages`));

  fireEvent.keyDown(screen.getByRole("button", { name: USER.name }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await act(async () => answer.resolve(invalid));

  expect(stored()).not.toContain(DRAFT);
});

// fails if: a session that ends with a 401 leaves the tab's drafts for whoever signs in next in it
it("a session that ends with a 401 forgets the tab's drafts", async () => {
  const unauthenticated = {
    status: 401,
    body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
  };
  renderApp({ ...ROUTES, [`POST /api/rooms/${ROOM_B.id}/messages`]: unauthenticated }, `/rooms/${ROOM_A.id}`);
  await type(DRAFT);
  await waitFor(() => expect(stored()).toContain(DRAFT));

  await open(ROOM_B);
  await type("Hello");
  fireEvent.keyDown(await composer(), { key: "Enter" });

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(stored()).not.toContain(DRAFT);
});

// fails if: a browser that refuses storage breaks the composer or the Room
it("a browser that refuses storage keeps the composer working", async () => {
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  // Only the drafts' storage refuses: the rest of the app reads its own keys as before.
  const draft = (key: string) => key.startsWith("agora:composer-draft:");
  const { getItem, setItem, removeItem } = Storage.prototype;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    return draft(key) ? refuse() : getItem.call(this, key);
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    return draft(key) ? refuse() : setItem.call(this, key, value);
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key) {
    return draft(key) ? refuse() : removeItem.call(this, key);
  });
  const app = renderApp(ROUTES, `/rooms/${ROOM_A.id}`);

  await type(DRAFT);
  // Leaving the Room saves at once what the wait had not saved yet.
  await open(ROOM_B);
  await type("Another");

  expect(await composer()).toHaveValue("Another");
  expect(screen.queryByRole("alert")).toBeNull();
  app.unmount();
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { rememberLastRoom } from "@/lib/last-room.ts";
import {
  NO_EVENTS,
  ROOM_A,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
  WORKSPACE,
} from "../testing/render-app.tsx";

// #474: one shell for Work, Library and Manage. Going from one area to another changes only what is beside the
// sidebar: the list of Rooms, and the Room the person had open, stay in the shell.

const ROUTES = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  "/api/members": { status: 200, body: { members: [], invites: [] } },
  "/api/rooms/all": { status: 200, body: { rooms: [] } },
};
const readsOf = (requests: string[], path: string) => requests.filter((request) => request === `GET ${path}`).length;

// fails if: coming back from Manage to Work reads the list of Rooms again, or shows Work before the Room opened before
it("going from a Room to Manage and back keeps the list of Rooms and opens the Room again, ready to write", async () => {
  const { api } = renderApp(ROUTES, `/rooms/${ROOM_A.id}`);
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(readsOf(api.requests, "/api/rooms")).toBe(1);

  fireEvent.click(within(sidebar()).getByRole("button", { name: "Manage" }));
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  // Manage opens no Room, not even the one the person had open.
  expect(readsOf(api.requests, `/api/rooms/${ROOM_A.id}`)).toBe(1);
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Work" }));

  expect(screen.queryByRole("heading", { level: 1, name: "Work" })).toBeNull();
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveFocus();
  expect(screen.getByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`);
  expect(readsOf(api.requests, "/api/rooms")).toBe(1);
});

// fails if: the browser's back and forward between Work, Library and Manage do not change the page, or read the list
// of Rooms again
it("back and forward move between Work, Library and Manage without reading the list of Rooms again", async () => {
  const { api } = renderApp(
    { ...ROUTES, "/api/agents": { status: 200, body: { agents: [], canCreate: true } } },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Library" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Manage" }));
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();

  act(() => window.history.back());
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  act(() => window.history.back());
  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  act(() => window.history.forward());
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  act(() => window.history.forward());
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(readsOf(api.requests, "/api/rooms")).toBe(1);
});

// fails if: a member at an address of Manage gets Manage, anything read for it, or an empty center instead of Work's
// home at its address (#474)
it("a member at an address of Manage gets Work's home, with nothing of Manage read", async () => {
  const { api } = renderApp(
    {
      "/api/me": {
        status: 200,
        body: { ...SIGNED_IN.body, workspace: { ...SIGNED_IN.body.workspace, role: "member" } },
      },
      "/api/rooms": ROOMS,
    },
    "/manage/rooms",
  );

  expect(await screen.findByRole("heading", { name: "Choose a Room" })).toBeVisible();
  expect(window.location.pathname).toBe("/");
  expect(within(sidebar()).queryByRole("button", { name: "Manage" })).toBeNull();
  expect(api.requests.filter((request) => request.includes("/rooms/all") || request.includes("/members"))).toEqual([]);
});

// fails if: Manage's pages in the shell's sidebar do not lead to each other, or an address with a trailing slash is
// not the page (#474)
it("the sidebar of Manage leads from All rooms to People, and the address of All rooms may end with a slash", async () => {
  renderApp(ROUTES, "/manage/rooms/");
  expect(await screen.findByRole("heading", { level: 1, name: "All rooms" })).toBeVisible();

  fireEvent.click(within(sidebar()).getByRole("link", { name: "People" }));
  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/people");
  fireEvent.click(within(sidebar()).getByRole("link", { name: "All Rooms" }));
  expect(await screen.findByRole("heading", { level: 1, name: "All rooms" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/rooms");
});

// fails if: a Room that fails to open in the shell says nothing, or gives no way to read it again
it("a Room that fails to open says so under Work, with Try again", async () => {
  renderApp({ ...ROUTES, [`/api/rooms/${ROOM_A.id}`]: { status: 503, body: {} } }, `/rooms/${ROOM_A.id}`);

  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Work" })).toBeVisible();
});

// fails if: Manage's own address, without a page, does not open People in the shell (#474)
it("the address of Manage alone opens People", async () => {
  renderApp(ROUTES, "/manage");

  expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
});

// fails if: a member at an address of Manage does not get the Room they had open last, as Work's home opens it (#474)
it("a member at an address of Manage gets the Room they had open last, as Work's home opens it", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_A.id);
  renderApp(
    {
      ...ROUTES,
      "/api/me": {
        status: 200,
        body: { ...SIGNED_IN.body, workspace: { ...SIGNED_IN.body.workspace, role: "member" } },
      },
    },
    "/manage/people",
  );

  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`);
});

// fails if: a member who goes back to an address of Manage in the browser stays on an empty page, not Work's home (#474)
it("a member who goes back to an address of Manage gets Work's home", async () => {
  renderApp(
    {
      ...ROUTES,
      "/api/me": {
        status: 200,
        body: { ...SIGNED_IN.body, workspace: { ...SIGNED_IN.body.workspace, role: "member" } },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });

  act(() => {
    window.history.pushState(null, "", "/manage/rooms");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

  await waitFor(() => expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`));
  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
});

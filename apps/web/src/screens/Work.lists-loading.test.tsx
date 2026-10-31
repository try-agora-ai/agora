import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// #476: a list that is read shows nothing for a second (the founder's rule of #111), then its skeleton.

afterEach(() => {
  vi.useRealTimers();
});

const NEVER = new Promise<{ status: number; body: unknown }>(() => undefined);
const skeleton = (within: ParentNode = document) => within.querySelector('[data-slot="skeleton"]');

// fails if: opening the app shows a skeleton before a second, or none after it while the session is read
it("opening the app shows nothing for a second while the session is read, then the skeleton", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp({ "/api/me": NEVER }, "/");

  await act(() => vi.advanceTimersByTimeAsync(900));
  expect(skeleton()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(skeleton()).not.toBeNull();
});

// fails if: the sidebar's Rooms show a skeleton before a second, or none after it while they are read
it("the sidebar's Rooms show nothing for a second while they are read, then the skeleton", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NEVER }, "/");
  await screen.findByRole("navigation", { name: "Sidebar" });

  await act(() => vi.advanceTimersByTimeAsync(900));
  expect(skeleton(sidebar())).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(skeleton(sidebar())).not.toBeNull();
});

// fails if: Files or My accounts show a skeleton before a second, none after it, or not in the shape of rows
it.each([
  ["/library/connections/files", "/api/library/files", "Loading files"],
  ["/accounts", "/api/me/tools", "Loading your accounts"],
])("%s shows nothing for a second while it is read, then rows of skeleton", async (path, list, loading) => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [list]: NEVER }, path);
  const status = await screen.findByRole("status", { name: loading });

  await act(() => vi.advanceTimersByTimeAsync(900));
  expect(document.querySelector("[data-library-skeleton]")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(status.parentElement?.querySelector("[data-library-skeleton]")).not.toBeNull();
});

// fails if: Files or My accounts keep their loading once the list answered, or once its reading failed (#476)
it.each([
  [
    "/library/connections/files",
    "/api/library/files",
    { files: [], connectedBy: null, connectedAt: null },
    "Loading files",
  ],
  ["/accounts", "/api/me/tools", { tools: [] }, "Loading your accounts"],
])("%s drops its loading once the list answers, and once its reading fails", async (path, list, body, loading) => {
  const answered = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [list]: { status: 200, body } }, path);
  await waitFor(() => expect(answered.api.requests).toContain(`GET ${list}`));
  await waitFor(() => expect(screen.queryByRole("status", { name: loading })).toBeNull());
  answered.container.remove();
  cleanup();

  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [list]: { status: 503, body: {} } }, path);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByRole("status", { name: loading })).toBeNull();
});

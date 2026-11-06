import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_ROOMS, ROOM_A, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

const collection = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1";
const connection = "connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2";
const tool = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c3";
const cases = [
  { path: "/", pending: ["/api/me"] },
  { path: "/", pending: ["/api/rooms"] },
  { path: `/rooms/${ROOM_A.id}`, pending: [`/api/rooms/${ROOM_A.id}`] },
  {
    path: `/rooms/${ROOM_A.id}`,
    pending: [`/api/rooms/${ROOM_A.id}/events`, `/api/rooms/${ROOM_A.id}/runs/attention`],
  },
  { path: "/manage/people", pending: ["/api/members"] },
  { path: "/manage/rooms", pending: ["/api/rooms/all"] },
  { path: "/library/agents", pending: ["/api/agents"] },
  { path: "/library/collections", pending: ["/api/collections"] },
  { path: `/library/collections/${collection}`, pending: [`/api/collections/${collection}`] },
  {
    path: `/library/collections/${collection}/edit`,
    pending: [`/api/collections/${collection}`],
  },
  { path: "/library/collections/new", pending: ["/api/library/data-sources"] },
  { path: "/library/connections", pending: ["/api/library/connections", "/api/library/files"] },
  { path: "/library/connections/files", pending: ["/api/library/files"] },
  {
    path: `/library/connections/${connection}`,
    pending: [
      "/api/library/connections",
      `/api/library/connections/${connection}/sync`,
      `/api/library/connections/${connection}/roots`,
    ],
  },
  { path: "/library/tools", pending: ["/api/library/tools"] },
  { path: `/library/tools/${tool}`, pending: [`/api/library/tools/${tool}`, "/api/collections"] },
];

// fails if: a screen passes no signal to any of its main or auxiliary reading effects, or omits cleanup
it.each(cases)("leaving $path cancels $pending", async ({ path, pending }) => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      ...Object.fromEntries(pending.map((url) => [url, Promise.withResolvers<never>().promise])),
    },
    path,
  );
  await waitFor(() => {
    for (const url of pending) expect(api.requests).toContain(`GET ${url}`);
  });
  const signals = pending.map((url) => api.signals[api.requests.indexOf(`GET ${url}`)]);
  expect(signals.every((signal) => signal && !signal.aborted)).toBe(true);
  cleanup();
  expect(signals.map((signal) => signal?.aborted)).toEqual(pending.map(() => true));
  await act(async () => undefined);
});

// fails if: the editor reads global sources before learning its permission, or leaves that reading alive on exit
it("leaving an Owner's Collection editor cancels sources read after the Collection allows content management", async () => {
  const collectionReply = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/collections/${collection}`]: collectionReply.promise,
      "/api/library/data-sources": Promise.withResolvers<never>().promise,
    },
    `/library/collections/${collection}/edit`,
  );
  await waitFor(() => expect(api.requests).toContain(`GET /api/collections/${collection}`));
  expect(api.requests).not.toContain("GET /api/library/data-sources");
  collectionReply.resolve({
    status: 200,
    body: {
      id: collection,
      name: "Docs",
      description: "Product documentation",
      audience: "restricted",
      items: [],
      createdAt: "2026-10-05T10:00:00.000Z",
      canManage: true,
      canManageContent: true,
    },
  });
  await waitFor(() => expect(api.requests).toContain("GET /api/library/data-sources"));
  const signals = [`GET /api/collections/${collection}`, "GET /api/library/data-sources"].map(
    (request) => api.signals[api.requests.indexOf(request)],
  );
  expect(signals.map((signal) => signal?.aborted)).toEqual([false, false]);
  cleanup();
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
  await act(async () => undefined);
});

// fails if: the optional development sign-in reading keeps running after the sign-in screen closes
it("leaving development sign-in cancels the optional people reading", async () => {
  vi.stubEnv("DEV", true);
  const { api } = renderApp({
    "/api/me": { status: 401, body: {} },
    "/api/auth/people": Promise.withResolvers<never>().promise,
  });
  await waitFor(() => expect(api.requests).toContain("GET /api/auth/people"));
  cleanup();
  expect(api.signals[api.requests.indexOf("GET /api/auth/people")]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: closing the agent form leaves the model or Tool-choice reading running
it("leaving the agent editor cancels its model and Tool-choice readings", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/agents/models": Promise.withResolvers<never>().promise,
      "/api/agents/tools": Promise.withResolvers<never>().promise,
      "/api/agents/skills": Promise.withResolvers<never>().promise,
    },
    "/library/agents",
  );
  fireEvent.pointerDown(await screen.findByRole("button", { name: "New agent" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "From scratch" }));
  await waitFor(() => expect(api.requests).toContain("GET /api/agents/tools"));
  const signals = ["GET /api/agents/models", "GET /api/agents/tools"].map(
    (url) => api.signals[api.requests.indexOf(url)],
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
});

// fails if: leaving the Collection list leaves the Owner's auxiliary data-source reading alive
it("leaving the Collection list cancels its data sources", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": Promise.withResolvers<never>().promise,
    },
    "/library/collections",
  );
  await waitFor(() => expect(api.requests).toContain("GET /api/library/data-sources"));
  cleanup();
  expect(api.signals[api.requests.indexOf("GET /api/library/data-sources")]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: leaving a loaded Collection leaves its auxiliary readings and access list alive
it("leaving an Owner's Collection cancels data sources, members and grants", async () => {
  const pending = ["/api/library/data-sources", "/api/members", `/api/collections/${collection}/grants`];
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/collections/${collection}`]: {
        status: 200,
        body: { id: collection, name: "Docs", items: [], createdAt: "2026-10-05T10:00:00.000Z", canManage: true },
      },
      ...Object.fromEntries(pending.map((url) => [url, Promise.withResolvers<never>().promise])),
    },
    `/library/collections/${collection}`,
  );
  await waitFor(() => {
    for (const url of pending) expect(api.requests).toContain(`GET ${url}`);
  });
  cleanup();
  expect(pending.map((url) => api.signals[api.requests.indexOf(`GET ${url}`)]?.aborted)).toEqual([true, true, true]);
  await act(async () => undefined);
});

// fails if: leaving the access log leaves its reading alive
it("leaving All rooms cancels the access log", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
      "/api/rooms/access-log": Promise.withResolvers<never>().promise,
    },
    "/manage/rooms",
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Access log" }));
  fireEvent.click(screen.getByRole("tab", { name: "Access log" }));
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms/access-log"));
  cleanup();
  expect(api.signals[api.requests.indexOf("GET /api/rooms/access-log")]?.aborted).toBe(true);
  await act(async () => undefined);
});

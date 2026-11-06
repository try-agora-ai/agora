import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { NO_ROOMS, SIGNED_IN } from "@/testing/web-fixtures.ts";
import { mountApp } from "./mount-app.tsx";

// fails if: /me starts in a render effect, or StrictMode asks for the initial session twice.
it("starts the session request before rendering and shares it with StrictMode", async () => {
  const session = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/me": session.promise, "/api/rooms": NO_ROOMS });
  const element = document.createElement("div");
  document.body.append(element);
  const client = createApiClient({ fetch: api.fetch });
  const live = fakeRealtime();
  const root = mountApp(element, { client, realtime: live.realtime, location: { pathname: "/", search: "" } });
  try {
    expect(api.requests).toEqual(["GET /api/me"]);
    expect(element.childNodes).toHaveLength(0);
    await act(async () => session.resolve(SIGNED_IN));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { level: 1, name: "What are we working on, Ada?" })).not.toBeNull(),
    );
    expect(api.requests.filter((request) => request === "GET /api/me")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

// fails if: Try again reuses the initial session failure instead of reading the session again.
it("retries a failed initial session with a fresh request", async () => {
  const api = fakeApiFetch({
    "/api/me": [{ status: 503, body: {} }, SIGNED_IN],
    "/api/rooms": NO_ROOMS,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const live = fakeRealtime();
  const root = mountApp(element, {
    client: createApiClient({ fetch: api.fetch }),
    realtime: live.realtime,
    location: { pathname: "/", search: "" },
  });
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { level: 1, name: "What are we working on, Ada?" })).not.toBeNull(),
    );
    expect(api.requests.filter((request) => request === "GET /api/me")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

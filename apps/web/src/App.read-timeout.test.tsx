import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderApp } from "./testing/render-app.tsx";

// fails if: an API that holds /me open leaves the opening screen loading forever
it("opening without an answer shows Try again after the deadline and can recover", async () => {
  vi.useFakeTimers();
  try {
    const { api } = renderApp({
      "/api/me": [
        Promise.withResolvers<never>().promise,
        {
          status: 200,
          body: {
            user: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada", email: "ada@example.com" },
            workspace: null,
          },
        },
      ],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByRole("textbox", { name: "Workspace name" })).toBeVisible();
    // fails if: recovery issues more than one new session read or starts unrelated requests
    expect(api.requests).toEqual(["GET /api/me", "GET /api/me"]);
  } finally {
    vi.useRealTimers();
  }
});

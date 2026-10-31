import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "./App.tsx";
import { reportRenderError } from "./components/agora/render-boundary.tsx";
import { createApiClient } from "./lib/api.ts";
import { fakeRealtime } from "./testing/fake-event-source.ts";

// fails if: a render exception outside the conversation removes the entire page
it("a render exception outside the conversation shows the brand page with Reload", async () => {
  const logged = vi.fn();
  vi.stubGlobal("reportError", logged);
  const location = {
    get pathname(): string {
      throw new Error("Broken navigation");
    },
    search: "",
  };
  let uncaught: unknown;
  try {
    render(<App client={createApiClient()} realtime={fakeRealtime().realtime} location={location} />, {
      onCaughtError: reportRenderError,
    });
  } catch (error) {
    uncaught = error;
  }
  expect(uncaught).toBeUndefined();
  // #706: the page of a failed render is a chunk of its own, already downloaded as the entry ran.
  expect(await screen.findByRole("link", { name: "Reload" })).toHaveAttribute("href", window.location.href);
  expect(screen.getByRole("heading", { name: "Agora" })).toBeVisible();
  expect(logged.mock.calls).toEqual([[new Error("Agora render failed.")]]);
  vi.unstubAllGlobals();
});

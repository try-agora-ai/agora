import { act, screen } from "@testing-library/react";
import * as ReactDOMClient from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("react-dom/client", { spy: true });

// fails if: the production entry point loses its caught-error handler and React publishes the private exception
it("the real application root reports a render failure without publishing its private text", async () => {
  const secret = "Private content in a render exception";
  const container = document.createElement("div");
  container.id = "root";
  document.body.append(container);
  const previousUrl = window.location.href;
  window.history.replaceState(null, "", "/invite#token=synthetic");
  const navigation = vi.spyOn(window.history, "replaceState").mockImplementation(() => {
    throw new Error(secret);
  });
  const roots = vi.mocked(ReactDOMClient.createRoot);
  const logged = vi.fn();
  vi.stubGlobal("reportError", logged);
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

  try {
    await act(async () => {
      await import("./main.tsx");
    });

    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(logged.mock.calls).toEqual([[new Error("Agora render failed.")]]);
    expect(consoleError.mock.calls).toEqual([]);
    expect(document.body.textContent).not.toContain(secret);
  } finally {
    await act(async () => {
      for (const result of roots.mock.results) {
        if (result.type === "return") result.value.unmount();
      }
    });
    navigation.mockRestore();
    roots.mockRestore();
    consoleError.mockRestore();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", previousUrl);
    container.remove();
  }
});

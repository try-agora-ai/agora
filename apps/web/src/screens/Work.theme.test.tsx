import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themePreference;
  document.documentElement.style.removeProperty("color-scheme");
});

// fails if: System stops following the OS, an explicit choice follows it, or returning to System needs a reload.
it("follows system changes until a person chooses a theme and resumes when System is selected", async () => {
  const original = window.matchMedia;
  const media = Object.assign(new EventTarget(), {
    matches: true,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
  }) satisfies MediaQueryList;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(prefers-color-scheme: dark)" ? media : original(query),
  );
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  await openAppearance();
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  act(() => {
    media.matches = false;
    media.dispatchEvent(new Event("change"));
  });
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
  act(() => media.dispatchEvent(new Event("change")));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  await openAppearance();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "System" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  expect(localStorage.getItem("agora:theme")).toBe("system");
});

// fails if: a storage change in another tab does not update the login screen or clearing the choice does not restore System.
it("updates the signed-out screen when another tab changes or clears the preference", async () => {
  localStorage.setItem("agora:theme", "invalid");
  renderApp(
    {
      "/api/me": {
        status: 401,
        body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
      },
    },
    "/sign-in",
  );
  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
  expect(document.documentElement.dataset.themePreference).toBe("system");
  localStorage.setItem("agora:theme", "dark");
  fireEvent(window, new StorageEvent("storage", { key: "unrelated", storageArea: localStorage }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  fireEvent(window, new StorageEvent("storage", { key: "agora:theme", storageArea: sessionStorage }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  fireEvent(window, new StorageEvent("storage", { key: "agora:theme", storageArea: localStorage }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  localStorage.clear();
  fireEvent(window, new StorageEvent("storage", { key: null, storageArea: localStorage }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  expect(document.documentElement.dataset.themePreference).toBe("system");
});

// fails if: denied browser storage prevents the app or the theme choice from working for this visit.
it("can change themes when browser storage is unavailable", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage is blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage is blocked");
  });
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  expect(await openAppearance()).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  await openAppearance();
  expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
});

async function openAppearance() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "Ada Lovelace" }), { key: "Enter" });
  return screen.findByRole("menuitemradio", { name: "System" });
}

// fails if: the account menu cannot choose a complete theme or loses the preference when the app opens again.
it("offers System by default and remembers a chosen theme when the app opens again", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  expect(await openAppearance()).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
  await waitFor(() => expect(document.documentElement).toHaveAttribute("data-theme", "dark"));
  expect(localStorage.getItem("agora:theme")).toBe("dark");
  cleanup();
  delete document.documentElement.dataset.themePreference;
  delete document.documentElement.dataset.theme;

  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  await openAppearance();
  expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Light" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  expect(document.documentElement.style.colorScheme).toBe("light");
  expect(localStorage.getItem("agora:theme")).toBe("light");
});

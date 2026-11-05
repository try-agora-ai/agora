import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTheme } from "../lib/theme.ts";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";
import { applyAppStyles } from "../testing/styles.ts";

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
  expect(document.documentElement.style.colorScheme).toBe("dark");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Light" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  await openAppearance();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "System" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  await openAppearance();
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
  cleanup();
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  await openAppearance();
  localStorage.setItem("agora:theme", "dark");
  fireEvent(window, new StorageEvent("storage", { key: "agora:theme", storageArea: localStorage }));
  expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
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
  const system = await screen.findByRole("menuitemradio", { name: "System" });
  expect(screen.getByRole("menuitem", { name: "My accounts" })).toBeVisible();
  return system;
}

// fails if: denied storage exposes an unresolved choice before the first screen can render.
it("defaults to System before screens render when reading browser storage is denied", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage is blocked");
  });
  const seen: string[] = [];
  renderHook(() => {
    const state = useTheme();
    seen.push(state.theme);
    return state;
  });
  expect(seen[0]).toBe("system");
});

// fails if: a detached app keeps changing the document in response to browser preference signals.
it("stops following browser signals after the app unmounts", async () => {
  const original = window.matchMedia;
  const media = Object.assign(new EventTarget(), {
    matches: true,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
  }) satisfies MediaQueryList;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => (query === media.media ? media : original(query)));
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  await screen.findByRole("button", { name: "Ada Lovelace" });
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  cleanup();
  media.matches = false;
  media.dispatchEvent(new Event("change"));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  localStorage.setItem("agora:theme", "light");
  fireEvent(window, new StorageEvent("storage", { key: "agora:theme", storageArea: localStorage }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  window.dispatchEvent(new Event("agora:theme"));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
});

// fails if: the wordmark inherits the sidebar palette over the painting, or the sidebar keeps ivory on a light surface.
it.each(["light", "dark"])("keeps the wordmark readable over the painting and in the %s sidebar", async (theme) => {
  localStorage.setItem("agora:theme", theme);
  applyAppStyles();
  renderApp({
    "/api/me": {
      status: 401,
      body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
    },
  });
  expect(getComputedStyle(await screen.findByRole("heading", { name: "Agora" })).color).toBe("var(--brand-foreground)");
  cleanup();
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
  expect(getComputedStyle(within(sidebar).getByText("Agora")).color).toBe("var(--foreground)");
});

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

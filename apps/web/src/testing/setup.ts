import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// Each test renders the build that ships, as `vite build` makes it; a test of the development build stubs `DEV` back.
// `unstubEnvs` in the configuration restores the real values after each test.
beforeEach(() => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
});

afterEach(() => {
  cleanup();
  // Work remembers the last Room opened in the browser; each test starts as a first visit.
  window.localStorage.clear();
});

// jsdom has no matchMedia; the shadcn Sidebar asks it whether the screen is a phone. Here it never is.
window.matchMedia ??= (query: string): MediaQueryList => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
});

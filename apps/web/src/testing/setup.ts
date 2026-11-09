import "@testing-library/jest-dom/vitest";
import { cleanup, configure, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { keepListsOf } from "@/lib/list-memory.ts";

// #340: a findBy or waitFor on a screen waits for CPU, not for a timer or a chain of fake answers: React renders the
// whole App and the query runs again on every DOM change. The longest wait of Manage.runs, Work.agents and
// Work.profile-menu took 0.21 s on an idle machine, 0.55 s with half the cores busy, and with the tests pinned to the
// E-cores beside a busy loop on each, 1.6 s at nice 10 (where the 1 s default fails) and 3.5 s at nice 12. The test
// limit in vite.config.ts rises with it, so a screen that never shows still fails here, with what it rendered.
configure({ asyncUtilTimeout: 5_000 });

// Each test renders the build that ships, as `vite build` makes it; a test of the development build stubs `DEV` back.
// `unstubEnvs` in the configuration restores the real values after each test.
beforeEach(() => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
  // jsdom has no layout; the production browser audit verifies mention scrolling and reduced motion. #420: it answers a
  // Promise, as Chrome does, so an effect that returns what it answers fails here as it does in the browser. #819: set
  // before each test, not once: a test that replaces it leaves its version on the prototype, for the rest of the worker.
  Element.prototype.scrollIntoView = () => Promise.resolve();
});

// #457: in the build each area and the Markdown parser are chunks, which Work and the App download as they open; here they
// are in before the first test, so a screen and a reply render at once. `message-markdown.loading.test.tsx` covers the
// reply that renders before the parser. Imported here, after the test file's own imports: `zod-config.test.ts` sets up
// Zod before any contract is built.
beforeAll(async () => {
  // #819: Testing Library sets this once, in the first file of a worker, and takes it back when that file ends.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const [{ preloadAreas }, { preloadLibrary }, { loadMarkdown }, { preloadRoomMemory }] = await Promise.all([
    import("@/screens/areas.ts"),
    import("@/screens/Work.tsx"),
    import("@/lib/load-markdown.ts"),
    import("@/components/agora/room-view.tsx"),
    // #819: the chunk `App.tsx` starts on its own. A worker that kept the other modules is here sooner than before, and
    // under a fake clock a test would reach the screen with the chunk still on its way, and nothing drawn.
    import("@/screens/outside.tsx"),
  ]);
  await Promise.all([preloadAreas(), preloadLibrary(), loadMarkdown(), preloadRoomMemory()]);
});

afterEach(() => {
  cleanup();
  // #476: each test opens its workspace with no list kept from the test before.
  keepListsOf(null);
  // Work remembers the last Room opened in the browser, and where the tab went to authorize a Connection (#257); each
  // test starts as a first visit.
  window.localStorage.clear();
  window.sessionStorage.clear();
  // #420: an open panel is in the address (`?panel=settings`); the next test opens its Room without it.
  window.history.replaceState(null, "", window.location.pathname);
  for (const style of document.head.querySelectorAll("style[data-app-styles]")) style.remove();
});

// #819: the worker keeps this document and this react-dom for the next test file.
afterAll(() => {
  // React keeps `mouseDown` from the last press with no release (a tab pressed by fireEvent.mouseDown), and while it is
  // set it fires no onSelect at all: the next file's caret would never move.
  const { container, unmount } = render(createElement("div"));
  fireEvent.mouseUp(container);
  unmount();
  document.title = "";
  document.head.replaceChildren();
  document.body.removeAttribute("style");
  document.body.removeAttribute("class");
  for (const { name } of Array.from(document.documentElement.attributes))
    document.documentElement.removeAttribute(name);
});

// jsdom parses its default stylesheet on the first getComputedStyle of each process, 0.1 to 0.2 s with the machine idle.
// Paid here, it stays out of the first test of each file, which otherwise ran several times slower than the next ones
// under load (#187).
getComputedStyle(document.body);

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

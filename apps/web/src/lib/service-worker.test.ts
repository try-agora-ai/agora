import { expect, it } from "vitest";
import script from "../../public/sw.js?raw";

// ADR-0117: the service worker shows the pushed line as it came, and a click opens only a path of this origin.

type Listener = (event: Record<string, unknown>) => void;

function load() {
  const listeners = new Map<string, Listener>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const self = {
    location: { origin: "https://app.test" },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
    },
    clients: {
      matchAll: async () => [],
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };
  new Function("self", script)(self);
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  };
  return { dispatch, shown, opened };
}

// fails if: the notification shows something else than what was pushed
it("shows the pushed title and line, with its tag and path", async () => {
  const worker = load();
  const message = { title: "Agora", body: "Atlas needs your approval in #weekly-sync", url: "/rooms/room_1", tag: "t" };
  await worker.dispatch("push", { data: { json: () => message } });
  expect(worker.shown).toEqual([
    {
      title: "Agora",
      options: {
        body: "Atlas needs your approval in #weekly-sync",
        tag: "t",
        icon: "/agora-icon.png",
        badge: "/favicon-32.png",
        data: { url: "/rooms/room_1" },
      },
    },
  ]);
});

// fails if: a click opens an address of another origin that a payload named
it("opens the pushed path on this origin, and never another origin", async () => {
  const worker = load();
  const click = (url: string) =>
    worker.dispatch("notificationclick", { notification: { close: () => undefined, data: { url } } });
  await click("/rooms/room_1");
  await click("https://evil.test/phish");
  await click("//evil.test/phish");
  expect(worker.opened).toEqual([
    "https://app.test/rooms/room_1",
    "https://app.test/waiting",
    "https://app.test/waiting",
  ]);
});

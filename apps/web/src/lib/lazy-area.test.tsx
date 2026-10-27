import { act, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AreaLoading } from "@/components/agora/area-loading.tsx";
import { lazyArea } from "./lazy-area.tsx";

// #457: an area in a chunk of its own waits for it behind the skeleton of #111, and renders at once once it is in.

const Page = ({ title }: { title: string }) => <h1>{title}</h1>;

/** An area whose chunk arrives when the test says. */
function heldArea() {
  let arrive: () => void = () => undefined;
  const area = lazyArea<{ title: string }>(
    "page",
    () =>
      new Promise((resolve) => {
        arrive = () => resolve(Page);
      }),
  );
  return { area, arrive: () => arrive() };
}

const skeleton = (container: HTMLElement) => container.querySelector('[data-slot="skeleton"]');

afterEach(() => {
  vi.useRealTimers();
});

// fails if: a quick chunk blinks the skeleton, a slow one shows nothing, or the area never shows once its chunk is in
it("an area opened before its chunk is in shows nothing for a second, then the skeleton, then the area", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { area, arrive } = heldArea();

  const { container } = render(
    <Suspense fallback={<AreaLoading className="h-13" />}>
      <area.Area title="Agents" />
    </Suspense>,
  );

  expect(skeleton(container)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(skeleton(container)).not.toBeNull();
  arrive();
  expect(await screen.findByRole("heading", { name: "Agents" })).toBeVisible();
  expect(skeleton(container)).toBeNull();
});

// fails if: an area whose chunk is already in still suspends, so the screen blinks on every visit
it("an area whose chunk is in renders at once, with no fallback", async () => {
  const { area, arrive } = heldArea();
  const loading = area.preload();
  arrive();
  await loading;

  render(
    <Suspense fallback={<p>Waiting</p>}>
      <area.Area title="Members" />
    </Suspense>,
  );

  expect(screen.getByRole("heading", { name: "Members" })).toBeVisible();
  expect(screen.queryByText("Waiting")).toBeNull();
});

/** What an area's chunk does on one load of the page: it arrives, or the server answers that it is gone. */
const arrives = () => lazyArea<{ title: string }>("work", () => Promise.resolve(Page), reloadPage);
const gone = new Error("Failed to fetch dynamically imported module: /assets/library-area-old.js");
const missing = () => lazyArea<{ title: string }>("library", () => Promise.reject(gone), reloadPage);
let reloads = 0;
const reloadPage = () => {
  reloads += 1;
};
/** What `preload` settled with once the pending work ran: the area, the error, or "pending" for a page reloading. */
const settled = (loading: Promise<unknown>) =>
  Promise.race([
    loading.catch((error: unknown) => error),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 0)),
  ]);

afterEach(() => {
  reloads = 0;
  window.sessionStorage.clear();
});

// fails if: another area loading clears the mark of a chunk that is gone, so the page reloads without end
it("a chunk that is gone reloads the page once, though another area loads after each reload", async () => {
  const before = { work: arrives(), library: missing() };
  expect(await settled(before.work.preload())).toBe(Page);
  expect(await settled(before.library.preload())).toBe("pending");

  // The page loaded again: the same chunks, the same browser tab.
  const after = { work: arrives(), library: missing() };
  expect(await settled(after.work.preload())).toBe(Page);
  expect(await settled(after.library.preload())).toBe(gone);
  expect(reloads).toBe(1);
});

// fails if: the mark of a chunk outlives the load that brought it, so the next deploy leaves the tab broken
it("a chunk that loads after its reload can reload the page again at the next deploy", async () => {
  expect(await settled(missing().preload())).toBe("pending");
  const returned = lazyArea<{ title: string }>("library", () => Promise.resolve(Page), reloadPage);
  expect(await settled(returned.preload())).toBe(Page);

  expect(await settled(missing().preload())).toBe("pending");
  expect(reloads).toBe(2);
});

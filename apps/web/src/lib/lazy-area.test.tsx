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

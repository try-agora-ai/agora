import { act, renderHook } from "@testing-library/react";
import { StrictMode, useCallback } from "react";
import { expect, it } from "vitest";
import { createApiClient, fetchMe } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { useReadRetry } from "./use-read-retry.ts";
import { useReadSignal } from "./use-read-signal.ts";
import { useReading } from "./use-reading.ts";

// fails if: event-driven readings survive their owner/key or StrictMode leaves the live scope already aborted
it("event-driven readings cancel on key change and unmount, including StrictMode's effect restart", async () => {
  const api = fakeApiFetch({ "/api/me": Promise.withResolvers<never>().promise });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender, unmount } = renderHook(({ key }) => useReadSignal(client, key), {
    initialProps: { key: "first" },
    wrapper: StrictMode,
  });
  const first = fetchMe(client, result.current());
  expect(api.signals[0]?.aborted).toBe(false);
  rerender({ key: "second" });
  const second = fetchMe(client, result.current());
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, false]);
  unmount();
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, true]);
  await Promise.all([first, second]);
});

// fails if: the polling read hook discards an obsolete answer without cancelling its actual network request
it("polling readings cancel the previous request when their key changes and when unmounted", async () => {
  const api = fakeApiFetch({ "/api/me": Promise.withResolvers<never>().promise });
  const client = createApiClient({ fetch: api.fetch });
  const { rerender, unmount } = renderHook(
    ({ key }) =>
      useReading(
        useCallback(
          (signal: AbortSignal) => {
            void key;
            return fetchMe(client, signal);
          },
          [key],
        ),
        () => false,
        () => undefined,
      ),
    { initialProps: { key: "first" } },
  );
  rerender({ key: "second" });
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, false]);
  unmount();
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, true]);
  await act(async () => undefined);
});

// fails if: an explicit refresh starts a second read without cancelling the first one
it("an explicit refresh cancels the previous read even without a key change", async () => {
  const api = fakeApiFetch({ "/api/me": Promise.withResolvers<never>().promise });
  const client = createApiClient({ fetch: api.fetch });
  const { result, unmount } = renderHook(() =>
    useReadRetry(
      useCallback((signal: AbortSignal) => fetchMe(client, signal), []),
      () => undefined,
    ),
  );
  let refreshed: Promise<void>;
  act(() => {
    refreshed = result.current.load();
  });
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, false]);
  unmount();
  await act(async () => {
    await refreshed;
  });
});

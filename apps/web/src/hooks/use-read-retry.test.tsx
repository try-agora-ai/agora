import { act, renderHook, waitFor } from "@testing-library/react";
import { useCallback, useState } from "react";
import { expect, it } from "vitest";
import { createApiClient, fetchMe } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { SIGNED_IN } from "@/testing/render-app.tsx";
import { useReadRetry } from "./use-read-retry.ts";

const FAILED = { status: 503, body: {} };
type Reply = { status: number; body: unknown };

function reading(replies: Array<Reply | Promise<Reply>>) {
  const api = fakeApiFetch({ "/api/me": replies });
  const client = createApiClient({ fetch: api.fetch });
  const hook = renderHook(() => {
    const [shown, setShown] = useState("opening");
    const read = useReadRetry(
      useCallback(() => fetchMe(client), []),
      (answer) => {
        setShown(answer.ok ? answer.value.user.name : answer.failure);
      },
    );
    return { ...read, shown };
  });
  return { api, ...hook };
}

// fails if: retry releases pending early or a second synchronous retry starts another HTTP reading
it("a retry stays pending and ignores another attempt until its answer", async () => {
  const held = Promise.withResolvers<Reply>();
  const { api, result } = reading([FAILED, held.promise, FAILED]);
  await waitFor(() => expect(result.current.shown).toBe("unavailable"));
  let done: Promise<void>;
  act(() => {
    done = result.current.retry();
    void result.current.retry();
  });
  expect(result.current.pending).toBe(true);
  expect(api.requests).toHaveLength(2);
  await act(async () => {
    held.resolve(FAILED);
    await done;
  });
  expect(result.current.pending).toBe(false);
  await act(async () => {
    // Another failure must offer a new attempt, rather than keeping a permanent lock.
    await result.current.retry();
  });
  expect(api.requests).toHaveLength(3);
});

// fails if: an older 503 can overwrite a newer 200 after a reading is superseded
it("a late 503 cannot replace the newer successful reading", async () => {
  const old = Promise.withResolvers<Reply>();
  const fresh = Promise.withResolvers<Reply>();
  const { result } = reading([FAILED, old.promise, fresh.promise]);
  await waitFor(() => expect(result.current.shown).toBe("unavailable"));
  let older: Promise<void>;
  let newer: Promise<void>;
  act(() => {
    older = result.current.load();
    newer = result.current.load();
  });
  await act(async () => {
    fresh.resolve(SIGNED_IN);
    await newer;
  });
  expect(result.current.shown).toBe("Ada Lovelace");
  await act(async () => {
    old.resolve(FAILED);
    await older;
  });
  expect(result.current.shown).toBe("Ada Lovelace");
  expect(result.current.pending).toBe(false);
});

// fails if: settling an obsolete request unlocks retries while the current reading is still on its way
it("an older answer cannot clear the pending state of a newer reading", async () => {
  const old = Promise.withResolvers<Reply>();
  const fresh = Promise.withResolvers<Reply>();
  const { result } = reading([FAILED, old.promise, fresh.promise]);
  await waitFor(() => expect(result.current.shown).toBe("unavailable"));
  let older: Promise<void>;
  let newer: Promise<void>;
  act(() => {
    older = result.current.load();
    newer = result.current.load();
  });
  await act(async () => {
    old.resolve(FAILED);
    await older;
  });
  expect(result.current.pending).toBe(true);
  await act(async () => {
    fresh.resolve(SIGNED_IN);
    await newer;
  });
  expect(result.current.pending).toBe(false);
});

// fails if: unmount lets an old response notify a page that no longer owns that reading
it("unmount discards a reading still on its way", async () => {
  const held = Promise.withResolvers<Reply>();
  const api = fakeApiFetch({ "/api/me": held.promise });
  const client = createApiClient({ fetch: api.fetch });
  const received: string[] = [];
  const { unmount } = renderHook(() =>
    useReadRetry(
      useCallback(() => fetchMe(client), []),
      () => received.push("answer"),
    ),
  );
  unmount();
  await act(async () => {
    held.resolve(SIGNED_IN);
    await held.promise;
  });
  expect(received).toEqual([]);
});

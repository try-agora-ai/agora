import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { useConversations } from "./use-conversations.ts";

// #900: the history of the personal chat: what each answer leaves in the list, whatever the order they come in.

const conversation = (n: number, title: string | null = `Title ${n}`) => ({
  id: `room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d${n}`,
  title,
  createdAt: "2026-10-05T10:00:00.000Z",
  agentId: null,
});
const [A, B, C] = [conversation(1), conversation(2), conversation(3)];
const page = (conversations: unknown[], next?: string) => ({
  status: 200,
  body: { conversations, ...(next === undefined ? {} : { next }) },
});
const LIST = "/api/conversations";
const BEFORE = `${LIST}?before=${B.id}`;
const FAILED = { status: 500, body: {} };
const EXPIRED = { status: 401, body: {} };
const failureText = (failure: string) => `Failed (${failure}).`;
const refused = {
  status: 400,
  body: { type: "about:blank", title: "No", status: 400, code: "validation_failed", detail: "Not that." },
};

function history(routes: Parameters<typeof fakeApiFetch>[0], enabled = true) {
  const api = fakeApiFetch(routes);
  const onSignedOut = vi.fn();
  const client = createApiClient({ fetch: api.fetch });
  const view = renderHook(
    (props: { client: typeof client; enabled: boolean }) =>
      useConversations({ client: props.client, enabled: props.enabled, onSignedOut, failureText }),
    { initialProps: { client, enabled } },
  );
  return { api, onSignedOut, client, ...view };
}
const ids = (list: Array<{ id: string }> | null) => list?.map(({ id }) => id) ?? null;

it("reads the first page when it is enabled, and not before", async () => {
  const { api, result, rerender, client } = history({ [LIST]: page([A, B], B.id) }, false);
  expect(api.requests).toEqual([]);
  expect(result.current.conversations).toBeNull();
  rerender({ client, enabled: true });
  await waitFor(() => expect(ids(result.current.conversations)).toEqual([A.id, B.id]));
  expect(result.current.hasMore).toBe(true);
  expect(result.current.error).toBeNull();
});

it("another client reads the list again", async () => {
  const { api, result, rerender } = history({ [LIST]: page([A]) });
  await waitFor(() => expect(result.current.conversations).not.toBeNull());
  const other = fakeApiFetch({ [LIST]: page([B]) });
  rerender({ client: createApiClient({ fetch: other.fetch }), enabled: true });
  await waitFor(() => expect(ids(result.current.conversations)).toEqual([B.id]));
  expect(other.requests).toEqual([`GET ${LIST}`]);
  expect(api.requests).toEqual([`GET ${LIST}`]);
});

// fails if: an error stays after the reading that fixed it, or a failure leaves the list as if it were read
it("a failed reading says why and leaves no list, and the next one takes the error away", async () => {
  const { result } = history({ [LIST]: [FAILED, page([A])] });
  await waitFor(() => expect(result.current.error).toBe("Failed (unavailable)."));
  expect(result.current.conversations).toBeNull();
  await act(() => result.current.retry());
  expect(ids(result.current.conversations)).toEqual([A.id]);
  expect(result.current.error).toBeNull();
});

it("a session that ended signs out, says nothing, and leaves no list", async () => {
  const { result, onSignedOut } = history({ [LIST]: EXPIRED });
  await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  expect(result.current.error).toBeNull();
  expect(result.current.conversations).toBeNull();
});

// fails if: a page is asked for with none left or twice at once, is added twice, or keeps the list on the old cursor
it("the next page comes once, after the cursor, with only what the list does not have", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, result } = history({ [LIST]: page([A, B], B.id), [BEFORE]: held.promise });
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  act(() => void result.current.loadMore());
  await waitFor(() => expect(result.current.loadingMore).toBe(true));
  await act(() => result.current.loadMore());
  expect(api.requests.filter((request) => request.includes("before="))).toHaveLength(1);
  await act(async () => held.resolve(page([B, C])));
  await waitFor(() => expect(result.current.loadingMore).toBe(false));
  expect(ids(result.current.conversations)).toEqual([A.id, B.id, C.id]);
  expect(result.current.hasMore).toBe(false);
  await act(() => result.current.loadMore());
  expect(api.requests.filter((request) => request.startsWith(`GET ${LIST}`))).toHaveLength(2);
});

// fails if: a failed page empties the list, stays as an error after the retry, or a session that ended goes unnoticed
it("a failed page says why, keeps the list and goes away with the next try", async () => {
  const { result, onSignedOut } = history({ [LIST]: page([A, B], B.id), [BEFORE]: [FAILED, page([C], C.id), EXPIRED] });
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  await act(() => result.current.loadMore());
  expect(result.current.moreError).toBe("Failed (unavailable).");
  expect(ids(result.current.conversations)).toEqual([A.id, B.id]);
  expect(onSignedOut).not.toHaveBeenCalled();
  expect(result.current.hasMore).toBe(true);
  await act(() => result.current.loadMore());
  expect(result.current.moreError).toBeNull();
  expect(ids(result.current.conversations)).toEqual([A.id, B.id, C.id]);
});

it("a page that finds the session ended signs out and adds nothing", async () => {
  const { result, onSignedOut } = history({ [LIST]: page([A, B], B.id), [BEFORE]: EXPIRED });
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  await act(() => result.current.loadMore());
  expect(onSignedOut).toHaveBeenCalledTimes(1);
  expect(result.current.moreError).toBeNull();
  expect(ids(result.current.conversations)).toEqual([A.id, B.id]);
});

// fails if: a conversation started before the list arrives is lost with the answer, shows twice, or takes another's place
it("what was added first stays first when the list arrives, once", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { result } = history({ [LIST]: held.promise });
  act(() => result.current.add(C));
  expect(result.current.conversations).toEqual([C]);
  act(() => result.current.add(A));
  act(() => result.current.add(A));
  expect(ids(result.current.conversations)).toEqual([A.id, C.id]);
  await act(async () => held.resolve(page([A, B])));
  await waitFor(() => expect(result.current.conversations).toHaveLength(3));
  expect(ids(result.current.conversations)).toEqual([C.id, A.id, B.id]);
});

// fails if: rename touches another conversation, or the list read again brings the old title back
it("rename changes that conversation, also in what the next list keeps", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { result, rerender, client } = history({
    [LIST]: [page([A, B]), held.promise],
    [`PATCH ${LIST}/${C.id}`]: { status: 200, body: { ...C, title: "New" } },
  });
  await waitFor(() => expect(result.current.conversations).toHaveLength(2));
  act(() => result.current.add(C));
  act(() => result.current.add(conversation(4)));
  await act(async () => expect(await result.current.rename(C.id, "New")).toBeNull());
  const titles = () => result.current.conversations?.map(({ title }) => title);
  expect(titles()).toEqual(["Title 4", "New", "Title 1", "Title 2"]);
  rerender({ client, enabled: false });
  rerender({ client, enabled: true });
  await act(async () => held.resolve(page([A])));
  await waitFor(() => expect(result.current.conversations).toHaveLength(3));
  expect(titles()).toEqual(["Title 4", "New", "Title 1"]);
});

it("rename before the list arrives changes nothing and throws nothing", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { result } = history({ [LIST]: held.promise, [`PATCH ${LIST}/${A.id}`]: { status: 200, body: A } });
  await act(async () => expect(await result.current.rename(A.id, "x")).toBeNull());
  expect(result.current.conversations).toBeNull();
  await act(async () => held.resolve(page([])));
});

it.each([
  [refused, "Not that.", 0],
  [FAILED, "Couldn't rename the conversation. Try again.", 0],
  [{ status: 404, body: {} }, "Couldn't rename the conversation. Try again.", 0],
  [EXPIRED, null, 1],
])("rename answered %j says %s", async (reply, said, out) => {
  const { result, onSignedOut } = history({ [LIST]: page([A]), [`PATCH ${LIST}/${A.id}`]: reply });
  await waitFor(() => expect(result.current.conversations).toHaveLength(1));
  await act(async () => expect(await result.current.rename(A.id, "x")).toBe(said));
  expect(result.current.conversations).toEqual([A]);
  expect(onSignedOut).toHaveBeenCalledTimes(out);
});

// fails if: delete takes another one out, or the list read again brings the deleted one back
it("delete takes that conversation out, also of what the next list keeps", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { result, rerender, client } = history({
    [LIST]: [page([A, B]), held.promise],
    [`DELETE ${LIST}/${C.id}`]: { status: 204, body: null },
  });
  await waitFor(() => expect(result.current.conversations).toHaveLength(2));
  const kept = conversation(4);
  act(() => result.current.add(kept));
  act(() => result.current.add(C));
  await act(async () => expect(await result.current.remove(C.id)).toBeNull());
  expect(ids(result.current.conversations)).toEqual([kept.id, A.id, B.id]);
  rerender({ client, enabled: false });
  rerender({ client, enabled: true });
  await act(async () => held.resolve(page([A])));
  await waitFor(() => expect(result.current.conversations).toHaveLength(2));
  expect(ids(result.current.conversations)).toEqual([kept.id, A.id]);
});

it("delete before the list arrives throws nothing", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { result } = history({ [LIST]: held.promise, [`DELETE ${LIST}/${A.id}`]: { status: 204, body: null } });
  await act(async () => expect(await result.current.remove(A.id)).toBeNull());
  expect(result.current.conversations).toBeNull();
  await act(async () => held.resolve(page([])));
});

it.each([
  [{ status: 404, body: {} }, null, 0, false],
  [FAILED, "Couldn't delete the conversation. Try again.", 0, true],
  [EXPIRED, null, 1, true],
])("delete answered %j says %s", async (reply, said, out, stays) => {
  const { result, onSignedOut } = history({ [LIST]: page([A]), [`DELETE ${LIST}/${A.id}`]: reply });
  await waitFor(() => expect(result.current.conversations).toHaveLength(1));
  await act(async () => expect(await result.current.remove(A.id)).toBe(said));
  expect(result.current.conversations).toEqual(stays ? [A] : []);
  expect(onSignedOut).toHaveBeenCalledTimes(out);
});

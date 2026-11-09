import {
  MemoryHistoryResponse,
  type MemoryKind,
  Problem,
  type ProblemCode,
  RoomEvent,
  RoomMemoryResponse,
  RoomMemorySettingsBody,
} from "@agora/contracts";
import type { ApiClient, ApiFailure, ApiResult } from "./api.ts";

// #988 (ADR-0110): the Room's memory as the web reads and changes it.

/** A change the API refused, with its `code`, the message to show and, for `possible_duplicate`, the similar items. */
export type MemoryChangeResult =
  | ApiResult<RoomEvent>
  | {
      ok: false;
      failure: "refused";
      code: ProblemCode;
      message: string;
      similar?: Array<{ memoryId: string; statement: string }> | undefined;
    }
  | { ok: false; failure: "not_found" };

async function send<T>(
  request: () => Promise<Response>,
  schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
): Promise<ApiResult<T> | Extract<MemoryChangeResult, { failure: "refused" | "not_found" }>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  if (res.status === 404) return { ok: false, failure: "not_found" };
  if (res.status >= 500 || res.status === 429) return { ok: false, failure: "unavailable" };
  const body: unknown = await res.json().catch(() => undefined);
  if ([400, 403, 409, 422].includes(res.status)) {
    const problem = Problem.safeParse(body);
    if (!problem.success) return { ok: false, failure: "unexpected" };
    return {
      ok: false,
      failure: "refused",
      code: problem.data.code,
      message: problem.data.detail ?? problem.data.title,
      similar: problem.data.similar,
    };
  }
  if (res.status !== 200 && res.status !== 201) return { ok: false, failure: "unexpected" };
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: "unexpected" };
}

const room = (client: ApiClient) => client.rooms[":roomId"].memory;

export const fetchRoomMemory = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  send(() => room(client).$get({ param: { roomId } }, { init: { signal } }), RoomMemoryResponse);

export const fetchMemoryHistory = (client: ApiClient, roomId: string, memoryId: string) =>
  send(() => room(client)[":memoryId"].history.$get({ param: { roomId, memoryId } }), MemoryHistoryResponse);

export type MarkMemoryInput = {
  eventId: string;
  kind: MemoryKind;
  statement: string;
  sourceSeq: number;
  assigneeUserId?: string | undefined;
  dueAt?: string | undefined;
  supersedesId?: string | undefined;
  keepSimilar?: boolean | undefined;
};

/** "Mark as decision" on a message. */
export const markMemory = (client: ApiClient, roomId: string, input: MarkMemoryInput): Promise<MemoryChangeResult> =>
  send(() => room(client).$post({ param: { roomId }, json: input }), RoomEvent);

export const forgetMemory = (client: ApiClient, roomId: string, memoryId: string, eventId: string) =>
  send(() => room(client)[":memoryId"].forget.$post({ param: { roomId, memoryId }, json: { eventId } }), RoomEvent);

export const eraseMemory = (client: ApiClient, roomId: string, memoryId: string, eventId: string) =>
  send(() => room(client)[":memoryId"].erase.$post({ param: { roomId, memoryId }, json: { eventId } }), RoomEvent);

/** An admin of the Room turns its memory on or off (D6). */
export const setRoomMemory = (client: ApiClient, roomId: string, enabled: boolean) =>
  send(() => room(client).settings.$put({ param: { roomId }, json: { enabled } }), RoomMemorySettingsBody);

/** The words a failure of the network or of the API reads as, beside a memory control. */
export const memoryFailureText = (failure: ApiFailure | "not_found" | "refused") =>
  failure === "not_found"
    ? "This item is no longer in Room memory."
    : failure === "unreachable"
      ? "Could not reach Agora. Try again."
      : "Something went wrong. Try again.";

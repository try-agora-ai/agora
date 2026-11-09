import { toPublicId } from "@agora/contracts";
import type { eraseMemory, forgetMemory, markMemory, setRoomMemory } from "@agora/domain";
import type { ProblemInput } from "../http/problem.ts";
import { assertNever, EVENT_ID_CONFLICT, NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

type ErrorOf<F extends (...args: never[]) => Promise<unknown>> = Extract<
  Awaited<ReturnType<F>>,
  { ok: false }
>["error"];
type MemoryError =
  | ErrorOf<typeof markMemory>
  | ErrorOf<typeof forgetMemory>
  | ErrorOf<typeof eraseMemory>
  | ErrorOf<typeof setRoomMemory>;

const NOT_A_MEMBER = {
  status: 403,
  code: "forbidden",
  title: "Forbidden",
  detail: "Only active members of the Room change its memory.",
} as const;

/** #988 (ADR-0110): each refusal of the Room's memory, by its code; a Room or an item one may not see is a 404. */
export function memoryProblem(error: MemoryError): ProblemInput<400 | 403 | 404 | 409 | 422> {
  switch (error.code) {
    case "room_not_found":
    case "memory_not_found":
    case "message_not_found":
      return NOT_FOUND;
    case "not_a_member":
      return NOT_A_MEMBER;
    case "not_allowed":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only an admin of the Room, or who confirmed the item, does this.",
      };
    case "room_archived":
      return ROOM_ARCHIVED;
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    case "memory_off":
      return {
        status: 409,
        code: "memory_off",
        title: "Memory is off",
        detail: "An admin of the Room turned its memory off.",
      };
    case "invalid_statement":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "statement: Use one sentence of 15 to 280 characters.",
      };
    case "assignee_not_found":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "assigneeUserId: Choose an active member of the Room.",
      };
    case "sensitive":
      return {
        status: 422,
        code: "sensitive",
        title: "Sensitive data",
        detail: "Memory never keeps document numbers, cards, keys or passwords.",
      };
    case "duplicate":
      return { status: 409, code: "duplicate", title: "Already in memory" };
    case "memory_full":
      return {
        status: 409,
        code: "memory_full",
        title: "Memory is full",
        detail: "This Room has 150 active items. Forget or replace one first.",
      };
    case "possible_duplicate":
      return {
        status: 409,
        code: "possible_duplicate",
        title: "Something similar is in memory",
        extensions: {
          similar: error.similar.map((item) => ({
            memoryId: toPublicId("memory", item.id),
            statement: item.statement,
          })),
        },
      };
    default:
      return assertNever(error);
  }
}

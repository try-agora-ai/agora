import { expect, it } from "vitest";
import { reactionProblem } from "./room-reactions.problems.ts";

// fails if: a domain refusal changes its HTTP status or public explanation, including defensive validation
it.each([
  ["room_not_found", { status: 404, code: "not_found", title: "Not found" }],
  ["not_a_member", { status: 403, code: "forbidden", title: "Forbidden", detail: "Only active members can react." }],
  [
    "room_archived",
    {
      status: 409,
      code: "room_archived",
      title: "Room archived",
      detail: "This Room is archived. An admin of the Room can restore it.",
    },
  ],
  [
    "event_id_conflict",
    {
      status: 409,
      code: "event_id_conflict",
      title: "Event id already used",
      detail: "This eventId was already used in the Room. Send the change with a new eventId.",
    },
  ],
  ["invalid_reaction", { status: 400, code: "validation_failed", title: "Invalid reaction" }],
] as const)("a reaction refused as %s has the documented problem", (code, expected) => {
  expect(reactionProblem({ code })).toEqual(expected);
});

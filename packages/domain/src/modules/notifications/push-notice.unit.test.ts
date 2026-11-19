import { expect, it } from "vitest";
import { pushMessageOf } from "./push-notice.ts";

// ADR-0124: the text of a browser notification is generic: who, the kind and where; never what was written.

const ROOM = "0190a5f0-0000-7000-8000-000000000001";

// fails if: a notice says more or other than who, the kind and where, or opens somewhere a person cannot reach it
it.each([
  ["approval", "#weekly-sync", "Atlas needs your approval in #weekly-sync", "/rooms/"],
  ["agent_waiting", null, "Atlas is waiting on you in your conversation", "/conversations/"],
  ["mention", "#weekly-sync", "Atlas mentioned you in #weekly-sync", "/rooms/"],
  // #1161: a direct message has no name; it opens at a Room's address (ADR-0135).
  ["direct_message", null, "Atlas sent you a direct message", "/rooms/"],
] as const)("a %s notice in %s reads %j", (kind, where, body, path) => {
  const message = pushMessageOf({
    kind,
    actorName: "Atlas",
    roomId: ROOM,
    roomName: where === null ? null : where.slice(1),
  });
  expect(message.body).toBe(body);
  expect(message.url.startsWith(`${path}room_`)).toBe(true);
  expect(message.tag.startsWith(`${kind}:room_`)).toBe(true);
  expect(message.title).toBe("Agora");
});

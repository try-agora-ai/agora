import { expect, it } from "vitest";
import { citedSources, sourceNameOf } from "./citations.ts";

// fails if: a memory citation opens an external document or loses its source message/date
it("opens the original Room message for a memory citation", () => {
  const [source] = citedSources("room_reply", 20, [
    {
      number: 1,
      sourceKind: "room_memory",
      kind: "decision",
      title: "Current decision",
      snippet: "Launch Friday",
      workspaceId: "workspace_acme",
      roomId: "room_launch",
      memoryId: "memory_item",
      versionId: "memory_version",
      status: "active",
      confirmedBy: null,
      recordedAt: "2026-11-10T12:00:00Z",
      validFrom: "2026-11-10T12:00:00Z",
      validTo: null,
      sources: [{ seq: 7, at: "2026-11-10T12:00:00Z" }],
    },
  ]);
  expect(source?.href).toBe("/api/rooms/room_launch/events?after=6&before=8&limit=1");
  expect(source?.location).toBe("Message #7 · 2026-11-10T12:00:00Z · memory_version");
  expect(source && sourceNameOf(source)).toBe("Room memory");
});

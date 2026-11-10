import { afterEach, expect, it, vi } from "vitest";
import { citedSources, locationOf, sourceNameOf } from "./citations.ts";

afterEach(() => vi.useRealTimers());

// fails if: a memory citation opens an external document or loses its source message/date
it("opens the original Room message for a memory citation", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  const viewMessage = vi.fn();
  const [source] = citedSources(
    "room_launch",
    20,
    [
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
    ],
    new Map(),
    viewMessage,
  );
  expect(source?.href).toBe("/rooms/room_launch#message-7");
  expect(source && locationOf(source)).toBe("Room memory · Message #7 · Nov 10");
  expect(source?.title).toBe("Decision");
  source?.onOpen?.();
  expect(viewMessage).toHaveBeenCalledWith(7);
  expect(source && sourceNameOf(source)).toBe("Room memory");
});

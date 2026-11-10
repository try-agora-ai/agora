import { expect, it } from "vitest";
import { MemoryItem, MemoryRecallTime } from "./memory.ts";

// fails if: the temporal contract accepts an ambiguous date or an unsupported axis, or changes its validity default
it("requires an explicit timestamp and distinguishes the two temporal axes additively", () => {
  expect(MemoryRecallTime.parse({ asOf: "2026-11-10T09:00:00-03:00" })).toEqual({
    asOf: "2026-11-10T09:00:00-03:00",
    asOfBasis: "valid",
  });
  expect(MemoryRecallTime.parse({ asOf: "2026-11-10T12:00:00Z", asOfBasis: "recorded" }).asOfBasis).toBe("recorded");
  for (const value of [
    { asOf: "2026-11-10" },
    { asOf: "2026-02-30T12:00:00Z" },
    { asOf: "2026-11-10T12:00:00Z", asOfBasis: "other" },
  ])
    expect(MemoryRecallTime.safeParse(value).success).toBe(false);
});

// fails if: an automatically admitted item cannot expose its evidence without inventing a human confirmation
it("a system item exposes literal evidence and validation separately from human confirmation", () => {
  const parsed = MemoryItem.safeParse({
    memoryId: "memory_019a4f92-4ca0-7000-8000-000000000001",
    kind: "decision",
    status: "active",
    statement: "We launch the beta on 10 January",
    rationale: null,
    sourceSeqs: [4],
    assigneeUserId: null,
    dueAt: null,
    validFrom: "2026-11-01T12:00:00.000Z",
    validTo: null,
    recordedAt: "2026-11-10T12:00:00.000Z",
    supersededAt: null,
    supersedesId: null,
    confirmedBy: null,
    retractedBy: null,
    retractedAt: null,
    erased: false,
    canErase: false,
    admission: {
      extractor: { model: "extractor", version: "v1", configuration: "config-1" },
      verifier: { model: "verifier", version: "v1", configuration: "config-2" },
      verdict: "supported",
      validatedAt: "2026-11-10T11:59:00.000Z",
      evidence: [
        {
          seq: 4,
          start: 0,
          end: 31,
          quote: "We launch the beta on 10 January",
          author: { type: "user", id: "user_019a4f92-4ca0-7000-8000-000000000002" },
          assertedAt: "2026-11-01T12:00:00.000Z",
        },
      ],
    },
    contestedAt: null,
    contestedBy: null,
    reprocessRequestedAt: null,
    conflictWithId: null,
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data.confirmedBy).toBe(null);
});

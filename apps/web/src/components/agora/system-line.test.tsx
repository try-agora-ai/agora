import type { RoomEvent } from "@agora/contracts";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SystemLine } from "./system-line.tsx";

// #440: the line of an archive says how many unfinished runs and pending approvals it cancelled.

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

const archived = (cancelled?: { runs: number; approvals: number }): Extract<RoomEvent, { type: "room.archived" }> => ({
  seq: 7,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  type: "room.archived",
  author: { type: "user", id: ADA },
  payload: cancelled === undefined ? {} : { cancelled },
  createdAt: "2026-10-31T10:00:00.000Z",
});

// fails if: the line of an archive does not say what it cancelled, in the singular or plural, or speaks of nothing
it.each([
  [undefined, "Ada Lovelace archived the Room"],
  [{ runs: 0, approvals: 0 }, "Ada Lovelace archived the Room"],
  [{ runs: 1, approvals: 0 }, "Ada Lovelace archived the Room · 1 run canceled"],
  [{ runs: 0, approvals: 2 }, "Ada Lovelace archived the Room · 2 approvals canceled"],
  [{ runs: 1, approvals: 1 }, "Ada Lovelace archived the Room · 1 run and 1 approval canceled"],
  [{ runs: 3, approvals: 2 }, "Ada Lovelace archived the Room · 3 runs and 2 approvals canceled"],
])("an archive that cancelled %o reads %s", (cancelled, line) => {
  render(<SystemLine event={archived(cancelled)} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  // The whole line, so a count of nothing ("· 0 runs canceled") is not taken for the line without one.
  expect(screen.getByRole("note").textContent).toBe(line);
});

// fails if: a restore reads as an archive, with or without a count
it("a restore reads as a restore", () => {
  const restored: Extract<RoomEvent, { type: "room.restored" }> = {
    ...archived(),
    seq: 8,
    type: "room.restored",
    payload: {},
  };

  render(<SystemLine event={restored} authorName="Ada Lovelace" nameOfAgent={() => "Atlas"} />);

  expect(screen.getByRole("note").textContent).toBe("Ada Lovelace restored the Room");
});

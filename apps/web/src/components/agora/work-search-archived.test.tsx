import { WorkSearchResponse } from "@agora/contracts";
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkSearchResults } from "./work-search.tsx";

// #711: the search of Work finds archived Rooms as any other, and says they are archived.

const OLD = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const LIVE = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";
const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const message = (roomId: string, roomName: string, roomArchived: boolean, seq: number) => ({
  roomId,
  roomName,
  roomArchived,
  seq,
  author: { type: "user" as const, id: ADA, name: "Ada Lovelace" },
  createdAt: "2026-10-02T10:00:00.000Z",
  snippet: "The mango plan",
});

const results = (name: string) =>
  within(screen.getByRole("region", { name }))
    .getAllByRole("button")
    .map((button) => button.textContent);

// fails if: an archived Room or a message of it shows without the badge, or a Room that is not archived shows it
it("an archived Room and its messages show the Archived badge; the others do not", () => {
  render(
    <WorkSearchResults
      query="mango"
      onOpenRoom={() => undefined}
      results={{
        rooms: [
          { id: LIVE, name: "New mango", archived: false },
          { id: OLD, name: "Old mango", archived: true },
        ],
        messages: [message(LIVE, "New mango", false, 2), message(OLD, "Old mango", true, 1)],
      }}
    />,
  );

  expect(results("Rooms results")).toEqual(["New mango", "Old mangoArchived"]);
  expect(results("Messages results")).toEqual([
    "New mango Ada Lovelace The mango plan",
    "Old mangoArchived Ada Lovelace The mango plan",
  ]);
});

// fails if: an answer of an API from before #711 does not read, or reads as archived
it("an answer without the fields reads as Rooms that are not archived", () => {
  const parsed = WorkSearchResponse.parse({
    rooms: [{ id: OLD, name: "Old mango" }],
    messages: [{ ...message(OLD, "Old mango", false, 1), roomArchived: undefined }],
  });

  expect(parsed.rooms[0]?.archived).toBe(false);
  expect(parsed.messages[0]?.roomArchived).toBe(false);
});

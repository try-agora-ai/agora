import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RoomsUsedBy } from "./rooms-used-by.tsx";

// fails if: the Used by of an agent does not mark the Room where it is suspended, or marks the others (#757)
it("the Used by of an agent marks only the Room where it is suspended", () => {
  render(
    <RoomsUsedBy
      rooms={{
        rooms: [
          { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Deals", suspended: true },
          { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Launch" },
        ],
        otherRooms: 0,
      }}
      error={null}
      pending={false}
      onRetry={() => undefined}
      label="Rooms with this agent"
      empty={{ title: "No Rooms", description: "Add it to a Room." }}
      onOpenRoom={() => undefined}
    />,
  );

  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Deals · suspended", "Launch"]);
});

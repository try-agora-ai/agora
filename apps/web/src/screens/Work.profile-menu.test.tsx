import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

// fails if: Sign out stays loose in the sidebar, the person's button does not open a menu, or the menu offers more
// than Sign out (#180: no workspace switching in epic 1)
it("Sign out is only in the profile menu, which the person's button opens with their name and email", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(screen.queryByText("Sign out")).toBeNull();
  const profile = screen.getByRole("button", { name: "Ada Lovelace" });
  expect(profile).toHaveAttribute("aria-haspopup", "menu");

  // Radix opens on Enter from the keyboard; jsdom has no pointer events for the mouse path.
  fireEvent.keyDown(profile, { key: "Enter" });

  // The menu is named after the person, without the initials of the avatar.
  const menu = await screen.findByRole("menu", { name: "Ada Lovelace" });
  expect(within(menu).getByText("Ada Lovelace")).toBeVisible();
  expect(within(menu).getByText("ada@example.com")).toBeVisible();
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Sign out"]);
});

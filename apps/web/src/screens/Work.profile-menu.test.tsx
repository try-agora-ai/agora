import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

// fails if: Sign out stays loose in the sidebar, the person's button does not open a menu, or the menu offers more
// than My accounts (#624), Notifications (ADR-0117) and Sign out (#180: no workspace switching in epic 1)
it("Sign out is only in the profile menu, which the person's button opens with their name and email", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(screen.queryByText("Sign out")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  const profile = screen.getByRole("button", { name: "Ada Lovelace" });
  expect(profile).not.toHaveTextContent("Ada Lovelace");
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
  ).toEqual(["My accounts", "Notifications", "Sign out"]);
});

// fails if: the person's button stays usable while the sign-out is on its way, so the menu opens again and a second
// sign-out goes out, or it stays locked after the API refused
it("the person's button is locked while the sign-out is on its way and unlocks when it fails", async () => {
  let answer: (reply: Error) => void = () => undefined;
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "POST /api/auth/sign-out": new Promise<Error>((resolve) => (answer = resolve)),
  });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  const profile = screen.getByRole("button", { name: "Ada Lovelace" });
  fireEvent.keyDown(profile, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

  await waitFor(() => expect(profile).toBeDisabled());
  fireEvent.keyDown(profile, { key: "Enter" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(api.requests.filter((call) => call === "POST /api/auth/sign-out")).toEqual(["POST /api/auth/sign-out"]);

  answer(new TypeError("Failed to fetch"));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Agora couldn't connect. Check your connection and try again.",
  );
  expect(profile).toBeEnabled();
});

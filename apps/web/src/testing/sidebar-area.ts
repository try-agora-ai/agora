import { act, fireEvent, screen, within } from "@testing-library/react";

type Area = "Work" | "Library" | "Manage";

/** Opening the menu is separate so chunk-loading journeys can observe the moment an area is chosen. */
export async function sidebarAreaItem(area: Area) {
  const sidebar =
    screen.queryByRole("navigation", { name: "Sidebar" }) ??
    (await screen.findByRole("navigation", { name: "Sidebar" }));
  fireEvent.keyDown(within(sidebar).getByRole("button", { name: /^(Work|Library|Manage)$/ }), { key: "Enter" });
  const menu = screen.getByRole("menu", { name: "Workspace areas" });
  return within(menu).getByRole("menuitem", { name: area });
}

/** Choose an existing workspace area through the same menu the person uses. */
export async function openSidebarArea(area: Area) {
  const item = await sidebarAreaItem(area);
  await act(async () => {
    fireEvent.click(item);
  });
}

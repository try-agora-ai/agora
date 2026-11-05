import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOMS, renderApp, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// fails if: Library lists a Room, mixes Setup with everyday pages, or gives agent managers Owner navigation.
it.each([
  { scenario: "Owner", role: "owner", canCreate: true, setup: true },
  { scenario: "member", role: "member", canCreate: false, setup: false },
  { scenario: "member with can_manage_agents", role: "member", canCreate: true, setup: false },
])(
  "Library separates daily use from Setup for $scenario and keeps Rooms in Work",
  async ({ role, canCreate, setup }) => {
    renderApp({
      "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role } } },
      "/api/rooms": ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    });

    await screen.findByRole("list", { name: "Rooms" });
    await openSidebarArea("Library");
    await screen.findByRole("searchbox", { name: "Search agents" });

    const navigation = within(sidebar());
    expect(navigation.getByRole("button", { name: "Library" })).toHaveTextContent("Library");
    expect(navigation.queryByRole("button", { name: "Work" })).toBeNull();
    expect(navigation.getByText("Agora")).toBeVisible();
    expect(navigation.queryByRole("list", { name: "Rooms" })).toBeNull();
    expect(navigation.queryByRole("button", { name: "New Room" })).toBeNull();
    expect(navigation.queryByText("Product launch")).toBeNull();
    expect(navigation.queryByText("Design team")).toBeNull();
    expect(
      within(navigation.getByRole("list", { name: "Library" }))
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Agents", "Collections"]);
    expect(navigation.queryAllByText("Setup")).toHaveLength(setup ? 1 : 0);
    fireEvent.keyDown(navigation.getByRole("button", { name: "Library" }), { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Workspace areas" });
    expect(within(menu).queryAllByRole("menuitem", { name: "Manage" })).toHaveLength(setup ? 1 : 0);
    expect(within(menu).getByRole("menuitem", { name: "Work" })).toHaveTextContent("Work");
    fireEvent.keyDown(menu, { key: "Escape" });
    if (setup) {
      expect(
        within(navigation.getByRole("list", { name: "Setup" }))
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual([
        ["Connections", "/library/connections"],
        ["Tools", "/library/tools"],
        ["Skills", "/library/skills"],
      ]);
    } else {
      expect(navigation.queryByRole("list", { name: "Setup" })).toBeNull();
      expect(navigation.queryByRole("link", { name: "Connections" })).toBeNull();
      expect(navigation.queryByRole("link", { name: "Tools" })).toBeNull();
    }

    await openSidebarArea("Work");
    const rooms = await screen.findByRole("list", { name: "Rooms" });
    expect(
      within(rooms)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Product launch", "Design team"]);
    expect(within(sidebar()).queryByText("Setup")).toBeNull();
  },
);

// fails if: a member at an address of Setup reads a "Page not found" whose sentence and button name different places,
// or Go to Agents does not lead there (#429, audit finding 12)
it.each(["/library/connections", "/library/tools", "/library/skills"])(
  "a member at %s reads Page not found, and Go to Agents leads to Agents",
  async (path) => {
    window.history.replaceState(null, "", path);
    renderApp(
      {
        "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } },
        "/api/rooms": ROOMS,
        "/api/agents": { status: 200, body: { agents: [], canCreate: false } },
      },
      path,
    );

    expect(await screen.findByText("Check the address, or go back to Agents.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Go to Agents" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
    expect(window.location.pathname).toBe("/library/agents");
  },
);

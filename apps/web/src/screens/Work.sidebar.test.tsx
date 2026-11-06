import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOMS, renderApp, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

// fails if: a pointer click loses the area menu after navigation, Escape or collapsing the sidebar.
it("a single pointer click opens the area selector after navigating and collapsing", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  renderApp({
    "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } },
    "/api/rooms": ROOMS,
    "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    "/api/members": { status: 200, body: { members: [], invites: [] } },
  });
  await screen.findByRole("list", { name: "Rooms" });
  const click = (element: HTMLElement) => {
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.pointerDown(element, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.pointerUp(element, { button: 0, pointerType: "mouse" });
    fireEvent.click(element);
  };
  for (const area of ["Work", "Library", "Manage"]) {
    const selector = within(sidebar()).getByRole("button", { name: /^(Work|Library|Manage)$/ });
    click(selector);
    expect(selector).toHaveAttribute("aria-expanded", "true");
    const menu = await screen.findByRole("menu", { name: "Workspace areas" });
    for (const name of ["Work", "Library", "Manage"]) {
      expect(within(menu).getByRole("menuitem", { name })).toBeVisible();
    }
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(selector).toHaveFocus());
    click(selector);
    expect(selector).toHaveAttribute("aria-expanded", "true");
    const destination = within(await screen.findByRole("menu", { name: "Workspace areas" })).getByRole("menuitem", {
      name: area,
    });
    // Radix restores focus in a queued callback; hold it until the next pointer click has reopened the menu.
    vi.useFakeTimers();
    try {
      click(destination);
      click(selector);
      expect(selector).toHaveAttribute("aria-expanded", "true");
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(selector).toHaveAttribute("aria-expanded", "true");
      fireEvent.keyDown(screen.getByRole("menu", { name: "Workspace areas" }), { key: "Escape" });
      await act(() => vi.runOnlyPendingTimersAsync());
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(selector).toHaveAttribute("aria-expanded", "false"));
    await waitFor(() => expect(selector).toHaveAccessibleName(area));
    click(within(sidebar()).getByRole("button", { name: "Collapse sidebar" }));
    click(within(sidebar()).getByRole("button", { name: "Expand sidebar" }));
    expect(selector).toHaveAttribute("aria-current", "page");
    click(selector);
    expect(selector).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(await screen.findByRole("menu", { name: "Workspace areas" }), { key: "Escape" });
    await waitFor(() => expect(selector).toHaveFocus());
  }
});

// fails if: the closing menu treats a click on its own selector as an outside dismissal of the next opening.
it("clicking the area selector during the previous menu's exit animation opens it", async () => {
  // jsdom does not run CSS animations; keep the real Presence lifecycle until animationend, as Chrome does.
  const motion = document.createElement("style");
  motion.textContent =
    '[role="menu"][data-state="open"] { animation-name: area-enter; } [role="menu"][data-state="closed"] { animation-name: area-exit; }';
  document.head.append(motion);
  onTestFinished(() => motion.remove());
  // Chrome's computed styles are live; jsdom's snapshot otherwise hides the exit animation from Radix Presence.
  const computedStyle = window.getComputedStyle.bind(window);
  const styleSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computedStyle(element, pseudo);
    Object.defineProperty(style, "animationName", { get: () => computedStyle(element, pseudo).animationName });
    return style;
  });
  onTestFinished(() => {
    styleSpy.mockRestore();
  });
  renderApp({
    "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } },
    "/api/rooms": ROOMS,
    "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
  });
  await screen.findByRole("list", { name: "Rooms" });
  const selector = within(sidebar()).getByRole("button", { name: "Work" });
  vi.useFakeTimers();
  try {
    fireEvent.pointerDown(selector, { button: 0, ctrlKey: false });
    await act(() => vi.advanceTimersByTimeAsync(0));
    const menu = screen.getByRole("menu", { name: "Workspace areas" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Library" }));
    await act(() => Promise.resolve());
    expect(selector).toHaveAccessibleName("Library");
    expect(selector).toHaveAttribute("aria-expanded", "false");
    expect(menu).toBeInTheDocument();
    fireEvent.pointerDown(selector, { button: 0, ctrlKey: false });
    fireEvent.pointerUp(selector, { button: 0 });
    fireEvent.click(selector);
    expect(selector).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu", { name: "Workspace areas" })).toBeVisible();
    fireEvent.keyDown(screen.getByRole("menu", { name: "Workspace areas" }), { key: "Escape" });
    const ended = Object.assign(new Event("animationend", { bubbles: true }), { animationName: "area-exit" });
    fireEvent(menu, ended);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(menu).not.toBeInTheDocument();
    expect(selector).toHaveFocus();
    fireEvent.pointerDown(selector, { button: 0, ctrlKey: false });
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.pointerDown(selector, { button: 0, ctrlKey: false });
    expect(selector).toHaveAttribute("aria-expanded", "false");
    fireEvent.pointerDown(selector, { button: 0, ctrlKey: false });
    expect(selector).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(screen.getByRole("main"), { button: 0, ctrlKey: false });
    expect(selector).toHaveAttribute("aria-expanded", "false");
  } finally {
    vi.useRealTimers();
  }
});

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

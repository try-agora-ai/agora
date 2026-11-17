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

const collection = (id: string, name: string, audience: "open" | "restricted") => ({
  id: `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${id}`,
  name,
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: false,
  audience,
});
const COMPANY = collection("c1", "Company", "open");
const HANDBOOK = collection("c2", "Handbook", "open");
const BOARD = collection("c3", "Board materials", "restricted");
const SALES = collection("c4", "Sales playbook", "restricted");
const linksOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);

// fails if: Library lists a Room, shows Owner pages to a member or to agent managers, puts Collections or Connections
// outside Knowledge, mixes open and restricted Collections, or duplicates a destination (#944).
it.each([
  {
    scenario: "Owner",
    role: "owner",
    canCreate: true,
    canCreateSkills: false,
    owner: true,
    collections: [BOARD, COMPANY, HANDBOOK],
    open: ["Company", "Handbook"],
    restricted: ["Board materials"],
  },
  {
    scenario: "member",
    role: "member",
    canCreate: false,
    canCreateSkills: false,
    owner: false,
    collections: [COMPANY, SALES],
    open: ["Company"],
    restricted: ["Sales playbook"],
  },
  {
    scenario: "member with can_manage_agents",
    role: "member",
    canCreate: true,
    canCreateSkills: false,
    owner: false,
    collections: [COMPANY],
    open: ["Company"],
    restricted: [],
  },
  {
    scenario: "member Governance lets create Skills (#996)",
    role: "member",
    canCreate: true,
    canCreateSkills: true,
    owner: false,
    collections: [COMPANY],
    open: ["Company"],
    restricted: [],
  },
])(
  "Library groups Agents, Owner pages and Knowledge for $scenario and keeps Rooms in Work",
  async ({ role, canCreate, canCreateSkills, owner, collections, open, restricted }) => {
    renderApp({
      "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role, canCreateSkills } } },
      "/api/rooms": ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate } },
      "/api/agents/models": { status: 200, body: { models: [] } },
      "/api/collections": { status: 200, body: { collections, canCreate: owner } },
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
    expect(navigation.queryByText("Setup")).toBeNull();
    await navigation.findByRole("link", { name: "Company" });
    const tree = collections.map(({ id, name }) => [name, `/library/collections/${id}`]);
    const ordered = [...open, ...restricted].map((name) => tree.find(([shown]) => shown === name));
    const knowledge = [["Collections", "/library/collections"], ...ordered];
    if (owner) knowledge.push(["Connections", "/library/connections"]);
    expect(linksOf(navigation.getByRole("list", { name: "Library" }))).toEqual([
      ["Agents", "/library/agents"],
      ...(owner || canCreateSkills ? [["Skills", "/library/skills"]] : []),
      ["Routines", "/library/routines"],
      ...(owner ? [["Tools", "/library/tools"]] : []),
      ...knowledge,
    ]);
    expect(navigation.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "true");
    expect(linksOf(navigation.getByRole("list", { name: "Knowledge" }))).toEqual(knowledge);
    expect(
      within(navigation.getByRole("list", { name: "Open to everyone" }))
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(open);
    if (restricted.length > 0) {
      expect(
        within(navigation.getByRole("list", { name: "Restricted" }))
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(restricted);
    } else {
      expect(navigation.queryByRole("list", { name: "Restricted" })).toBeNull();
      expect(navigation.queryByText("Restricted")).toBeNull();
    }
    fireEvent.keyDown(navigation.getByRole("button", { name: "Library" }), { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Workspace areas" });
    expect(within(menu).queryAllByRole("menuitem", { name: "Manage" })).toHaveLength(owner ? 1 : 0);
    expect(within(menu).getByRole("menuitem", { name: "Work" })).toHaveTextContent("Work");
    fireEvent.keyDown(menu, { key: "Escape" });

    await openSidebarArea("Work");
    const rooms = await screen.findByRole("list", { name: "Rooms" });
    expect(
      within(rooms)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Product launch", "Design team"]);
    expect(within(sidebar()).queryByText("Knowledge")).toBeNull();
  },
);

// fails if: a member at an address of an Owner page reads a "Page not found" whose sentence and button name different places,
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

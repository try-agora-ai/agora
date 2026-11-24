import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { applyAppStyles } from "@/testing/styles.ts";
import { AppSidebar } from "./app-sidebar.tsx";
import { Wordmark } from "./wordmark.tsx";

type Area = "work" | "library" | "manage";
type Page = "agents" | "collections" | "connections" | "tools" | "skills";
const user = {
  id: "user_01a149ef-6968-776e-8689-a7e5b4999c0d",
  name: "Ana Lima",
  email: "ana@acme.test",
  photoVersion: null,
};
const workspace = {
  id: "workspace_01a149ef-6984-7b5e-a3e4-118754189273",
  name: "Acme",
  slug: "acme",
  role: "owner" as const,
  canCreateSkills: true,
};
const noop = () => undefined;
const width = window.innerWidth;
afterEach(() => {
  window.innerWidth = width;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function shell({
  area = "library",
  page = "agents",
  collections = null,
  onWork = noop,
  onLibrary = noop,
  onManage = noop,
  defaultOpen = true,
}: {
  area?: Area;
  page?: Page;
  collections?: Array<{ id: string; name: string }> | null;
  onWork?: () => void;
  onLibrary?: () => void;
  onManage?: () => void;
  defaultOpen?: boolean;
} = {}) {
  const shared = {
    user,
    workspace,
    rooms: [],
    roomsError: null,
    onRetryRooms: async () => undefined,
    selectedRoomId: null,
    onOpenRoom: noop,
    onNewRoom: noop,
    onOpenWork: onWork,
    onOpenLibrary: onLibrary,
    onOpenManage: onManage,
    onSignOut: noop,
    signingOut: false,
    signOutError: null,
    library: {
      page,
      onOpenAgents: noop,
      onOpenConnections: noop,
      onOpenCollections: noop,
      onOpenTools: noop,
      onOpenSkills: noop,
      collections,
      collectionId: collections?.[0]?.id ?? null,
      onOpenCollection: noop,
    },
  };
  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      {area === "manage" ? (
        <AppSidebar
          {...shared}
          area="manage"
          page="members"
          onOpenMembers={noop}
          onOpenAllRooms={noop}
          onOpenGovernance={noop}
          onOpenSecurity={noop}
          onOpenRuns={noop}
          onOpenModels={noop}
          onOpenUsage={noop}
          onOpenBilling={noop}
        />
      ) : (
        <AppSidebar {...shared} area={area} />
      )}
    </SidebarProvider>
  );
}
function child(parent: Element, selector: string) {
  const found = parent.querySelector(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
function expectStyle(element: Element, values: Partial<CSSStyleDeclaration>) {
  const style = getComputedStyle(element);
  for (const [property, value] of Object.entries(values)) {
    expect(style.getPropertyValue(property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)), property).toBe(
      value,
    );
  }
}
const nav = () => screen.getByRole("navigation", { name: "Sidebar" });

// fails if: the compact shell loses its widths, aligned rows, vertical rail, or account spacing, or the collapsed area
// selector keeps the expanded left padding that pushes its icon off the rail's axis.
it("the expanded and collapsed shell retain their compact geometry", () => {
  applyAppStyles();
  render(shell());
  const navigation = nav();
  expectStyle(navigation, {
    width: "calc(var(--spacing) * 64)",
  });
  const header = child(navigation, '[data-slot="sidebar-header"]');
  const brandRow = child(header, ":scope > div");
  expectStyle(brandRow, {
    display: "flex",
    height: "calc(var(--spacing) * 7)",
    justifyContent: "space-between",
  });
  const selector = screen.getByRole("button", { name: "Library" });
  expectStyle(selector, { height: "calc(var(--spacing) * 10)", display: "inline-flex" });
  expect(selector).toHaveAttribute("aria-haspopup", "menu");
  const content = child(navigation, '[data-slot="sidebar-content"]');
  expectStyle(content, {
    display: "flex",
    paddingTop: "calc(var(--spacing) * 2)",
    gap: "0px",
  });
  const profile = screen.getByRole("button", { name: "Ana Lima" });
  expect(profile).toHaveTextContent("Ana Lima");
  expectStyle(profile, {
    height: "calc(var(--spacing) * 10)",
  });
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expectStyle(navigation, {
    width: "calc(var(--spacing) * 14)",
  });
  expectStyle(brandRow, { display: "flex", flexDirection: "column" });
  // The icon sits on the rail's axis with the toggle and Search above and below it: no padding on one side only.
  expectStyle(selector, { height: "calc(var(--spacing) * 8)", justifyContent: "center" });
  expect(
    [getComputedStyle(selector).paddingLeft, getComputedStyle(selector).paddingRight].map(Number.parseFloat),
  ).toEqual([0, 0]);
  expect(getComputedStyle(content).display).toBe("none");
  expectStyle(profile, {
    height: "calc(var(--spacing) * 10)",
    justifyContent: "center",
  });
  expect(profile).not.toHaveTextContent("Ana Lima");
});

// fails if: mobile falls back to an unbounded desktop sidebar in the drawer.
it("the mobile drawer bounds the sidebar to the viewport", () => {
  window.innerWidth = 320;
  applyAppStyles();
  render(shell({ defaultOpen: false }));
  fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
  expectStyle(nav(), {
    width: "calc(var(--spacing) * 64)",
    maxWidth: "calc(100vw - var(--spacing) * 8)",
  });
  expect(screen.getByRole("button", { name: "Library" })).toHaveTextContent("Library");
  expect(screen.queryByRole("button", { name: "Work" })).toBeNull();
  expect(screen.getByRole("link", { name: "Agents" })).toBeVisible();
});

// fails if: the area menu loses the current context, full names or one of its real actions.
it.each(["work", "library", "manage"] as const)(
  "%s identifies the current area in its menu and opens other areas",
  async (area) => {
    const onWork = vi.fn();
    const onLibrary = vi.fn();
    const onManage = vi.fn();
    render(shell({ area, onWork, onLibrary, onManage }));
    const trigger = screen.getByRole("button", { name: /^(Work|Library|Manage)$/ });
    expect(trigger).toHaveAttribute("aria-current", "page");
    expect(trigger).toHaveTextContent({ work: "Work", library: "Library", manage: "Manage" }[area]);
    for (const name of ["Work", "Library", "Manage"]) {
      fireEvent.keyDown(trigger, { key: "Enter" });
      const menu = await screen.findByRole("menu", { name: "Workspace areas" });
      const item = within(menu).getByRole("menuitem", { name });
      expect(item).toHaveTextContent(name);
      if (name.toLowerCase() === area) {
        expect(item).toHaveAttribute("aria-current", "page");
        expect(item.querySelectorAll("svg")).toHaveLength(2);
        expect(item.querySelectorAll("svg").item(1)).toBeVisible();
      } else {
        expect(item).not.toHaveAttribute("aria-current");
        expect(item.querySelectorAll("svg")).toHaveLength(1);
      }
      fireEvent.click(item);
      await waitFor(() => expect(screen.queryByRole("menu", { name: "Workspace areas" })).toBeNull());
    }
    expect(onWork).toHaveBeenCalledTimes(area === "work" ? 0 : 1);
    expect(onLibrary).toHaveBeenCalledTimes(area === "library" ? 0 : 1);
    expect(onManage).toHaveBeenCalledTimes(area === "manage" ? 0 : 1);
  },
);

// fails if: the icon-only rail or its expand/collapse control loses a tooltip.
it("the rail names the current area and both states of its toggle in tooltips", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  render(shell());
  await act(async () => screen.getByRole("button", { name: "Collapse sidebar" }).focus());
  expect(await screen.findByRole("tooltip", { name: "Collapse sidebar" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  await act(async () => {
    screen.getByRole("button", { name: "Expand sidebar" }).blur();
    screen.getByRole("button", { name: "Expand sidebar" }).focus();
  });
  expect(await screen.findByRole("tooltip", { name: "Expand sidebar" })).toBeVisible();
  for (const name of ["Library"]) {
    await act(async () => screen.getByRole("button", { name }).focus());
    const tooltip = await screen.findByRole("tooltip", { name });
    expect(tooltip).toBeVisible();
    expect(tooltip.closest('[data-slot="tooltip-content"]')).toHaveAttribute("data-side", "right");
  }
});

// fails if: an existing local preference is lost or expanding Knowledge is not remembered on the next visit.
it("Knowledge restores the stored preference and remembers expanding again", () => {
  localStorage.setItem(`agora:sidebar-knowledge:${workspace.id}:${user.id}`, "collapsed");
  const first = render(shell());
  expect(screen.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "Knowledge" }));
  first.unmount();
  render(shell());
  expect(screen.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "true");
});

// fails if: Knowledge navigation becomes unavailable when the browser blocks storage.
it("Knowledge keeps working when the browser refuses to read or save its preference", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  render(shell());
  const knowledge = screen.getByRole("button", { name: "Knowledge" });
  expect(knowledge).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(knowledge);
  expect(screen.queryByRole("link", { name: "Connections" })).toBeNull();
  fireEvent.click(knowledge);
  expect(screen.getByRole("link", { name: "Connections" })).toBeVisible();
});

// fails if: a selected Knowledge destination stays hidden by the saved collapsed state, an Owner page outside it opens
// Knowledge, or another destination is selected too.
it.each([
  { page: "collections", inKnowledge: true },
  { page: "connections", inKnowledge: true },
  { page: "tools", inKnowledge: false },
  { page: "skills", inKnowledge: false },
] as const)("Library shows $page as its only current destination", ({ page, inKnowledge }) => {
  localStorage.setItem(`agora:sidebar-knowledge:${workspace.id}:${user.id}`, "collapsed");
  applyAppStyles();
  render(shell({ page }));
  const knowledge = screen.getByRole("button", { name: "Knowledge" });
  expect(knowledge).toHaveAttribute("aria-expanded", String(inKnowledge));
  const links = within(screen.getByRole("list", { name: "Library" })).getAllByRole("link");
  expect(
    links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent?.toLowerCase()),
  ).toEqual([page]);
  for (const link of links) {
    expect(getComputedStyle(link).backgroundColor).toBe(
      link.textContent?.toLowerCase() === page ? "var(--sidebar-accent)" : "rgba(0, 0, 0, 0)",
    );
  }
  const icon = child(knowledge, "svg");
  expectStyle(icon, { width: "calc(var(--spacing) * 4)", ...(inKnowledge ? { rotate: "90deg" } : {}) });
});

// fails if: the Collections list is hidden even after it has an actual selected Collection.
it("a populated Collection tree keeps its current Collection and can be collapsed", () => {
  render(shell({ collections: [{ id: "collection_01a149ef-68cc-745b-8e55-086b22242784", name: "Guides" }] }));
  expect(screen.getByRole("link", { name: "Guides" })).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByRole("button", { name: "Collapse Collections" }));
  expect(screen.queryByRole("link", { name: "Guides" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Expand Collections" }));
  expect(screen.getByRole("link", { name: "Guides" })).toBeVisible();
});

// fails if: the unabridged brand defaults to A outside the rail.
it("the wordmark keeps its full default brand outside collapsed navigation", () => {
  render(<Wordmark color="ink" />);
  expect(screen.getByText("Agora")).toBeVisible();
  expect(screen.queryByText("A")).toBeNull();
});

// fails if: a destination that does not move focus leaves keyboard navigation on the removed menu item.
it.each([true, false])(
  "choosing an area without a new focus target returns to its selector (page=%s)",
  async (page) => {
    render(
      <>
        {shell()}
        {page && (
          <main>
            <h1>Current page</h1>
          </main>
        )}
      </>,
    );
    const selector = screen.getByRole("button", { name: "Library" });
    fireEvent.keyDown(selector, { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Workspace areas" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Work" }));
    await waitFor(() => expect(selector).toHaveFocus());
  },
);

// fails if: the menu covers the rail controls, or loses its anchored position below the expanded selector.
it.each([
  { expanded: true, side: "bottom" },
  { expanded: false, side: "right" },
])("the area menu opens to $side with expanded=$expanded", async ({ expanded, side }) => {
  render(shell({ defaultOpen: expanded }));
  fireEvent.keyDown(screen.getByRole("button", { name: "Library" }), { key: "Enter" });
  const menu = await screen.findByRole("menu", { name: "Workspace areas" });
  expect(menu).toHaveAttribute("data-side", side);
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Work", "Library", "Manage"]);
});

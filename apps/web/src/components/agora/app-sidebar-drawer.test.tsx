import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "./app-sidebar.tsx";

// #478 (WCAG 1.4.10): below the breakpoint the sidebar is a drawer, opened by a button the page keeps in its corner.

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
const wide = window.innerWidth;

afterEach(() => {
  window.innerWidth = wide;
});

/** The shell's sidebar, as Work draws it, at the address `path`. */
function Shell({ path }: { path: string }) {
  return (
    <SidebarProvider>
      <AppSidebar
        area="work"
        path={path}
        user={user}
        workspace={workspace}
        rooms={[]}
        roomsError={null}
        onRetryRooms={vi.fn(async () => undefined)}
        selectedRoomId={null}
        onOpenRoom={vi.fn()}
        onNewRoom={vi.fn()}
        onOpenWork={vi.fn()}
        onOpenLibrary={vi.fn()}
        onOpenManage={vi.fn()}
        onSignOut={vi.fn()}
        signingOut={false}
        signOutError={null}
      />
    </SidebarProvider>
  );
}

const sidebar = () => screen.queryByRole("navigation", { name: "Sidebar" });
const opener = () => screen.getByRole("button", { name: "Open sidebar" });

// fails if: below the breakpoint the sidebar stays on the page, its button is missing, or it does not open the drawer
it("below the breakpoint the sidebar waits in a drawer that its button opens", () => {
  window.innerWidth = 320;
  render(<Shell path="/" />);

  expect(sidebar()).toBeNull();
  fireEvent.click(opener());

  expect(sidebar()).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Sidebar" })).toContainElement(sidebar());
  for (const area of ["Work"]) {
    expect(
      within(screen.getByRole("navigation", { name: "Sidebar" })).getByRole("button", { name: area }),
    ).toHaveTextContent(area);
  }
  expect(screen.queryByRole("button", { name: "Collapse sidebar" })).toBeNull();
});

// fails if: Esc leaves the drawer open, or the focus is lost instead of going back to the drawer's button
it("Esc closes the drawer, and the focus goes back to its button", async () => {
  window.innerWidth = 320;
  render(<Shell path="/" />);
  opener().focus();
  fireEvent.click(opener());
  expect(sidebar()).toBeVisible();

  fireEvent.keyDown(screen.getByRole("dialog", { name: "Sidebar" }), { key: "Escape" });

  await waitFor(() => expect(sidebar()).toBeNull());
  await waitFor(() => expect(opener()).toHaveFocus());
});

// fails if: a place chosen in the drawer opens under the drawer, still open
it("a new address closes the drawer", () => {
  window.innerWidth = 320;
  const { rerender } = render(<Shell path="/" />);
  fireEvent.click(opener());
  expect(sidebar()).toBeVisible();

  rerender(<Shell path="/library/agents" />);

  expect(sidebar()).toBeNull();
});

// fails if: above the breakpoint the sidebar goes into a drawer, or the page gets the drawer's button
it("above the breakpoint the sidebar is on the page, without the drawer's button", () => {
  render(<Shell path="/" />);

  expect(sidebar()).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open sidebar" })).toBeNull();
});

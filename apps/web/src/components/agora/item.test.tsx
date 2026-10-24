import { fireEvent, render, screen, within } from "@testing-library/react";
import { Hash, Users } from "lucide-react";
import { expect, it, vi } from "vitest";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar";
import { Item } from "./item.tsx";

const renderItem = (state: "default" | "active", onOpen = vi.fn()) => {
  render(
    <SidebarProvider>
      <SidebarMenu>
        <Item state={state} icon={Users} label="Members" href="/manage/members" onOpen={onOpen} />
      </SidebarMenu>
    </SidebarProvider>,
  );
  return onOpen;
};

// fails if: the page or Room open is not announced as the current page, or another link is
it.each([
  ["active", "page"],
  ["default", null],
] as const)("State=%s sets aria-current to %s", (state, current) => {
  renderItem(state);

  const link = screen.getByRole("link", { name: "Members" });
  expect(link).toHaveAttribute("href", "/manage/members");
  if (current === null) expect(link).not.toHaveAttribute("aria-current");
  else expect(link).toHaveAttribute("aria-current", current);
});

// fails if: State=Active loses the sidebar's primary fill, the one the library draws
it.each([
  ["active", "true"],
  ["default", "false"],
] as const)("State=%s has data-active=%s, which turns the sidebar primary fill on", (state, active) => {
  renderItem(state);

  const link = screen.getByRole("link", { name: "Members" });
  expect(link).toHaveAttribute("data-active", active);
  expect(link).toHaveClass("data-active:bg-sidebar-primary", "data-active:text-sidebar-primary-foreground");
});

// fails if: a plain click leaves the page, or a click with a modifier stays instead of opening a new tab
it("a plain click opens in the page; a click with Ctrl is left to the browser", () => {
  const onOpen = renderItem("default");
  const link = screen.getByRole("link", { name: "Members" });

  expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();

  expect(fireEvent.click(link)).toBe(false);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

const renderRoom = (
  state: "default" | "active",
  signals: { mentioned?: boolean; working?: boolean; noAccess?: boolean },
) =>
  render(
    <SidebarProvider>
      <SidebarMenu>
        <Item state={state} icon={Hash} label="Launch plan" href="/rooms/launch" onOpen={vi.fn()} {...signals} />
      </SidebarMenu>
    </SidebarProvider>,
  );

// fails if: the "@" or the working dots are only a symbol or a colour, with nothing for a screen reader
it.each([
  [{ mentioned: true }, "Launch plan, mentioned"],
  [{ working: true }, "Launch plan, agent working"],
  [{ mentioned: true, working: true }, "Launch plan, agent working, mentioned"],
  [{}, "Launch plan"],
] as const)("a Room with %o is read as %s", (signals, name) => {
  renderRoom("default", signals);

  expect(screen.getByRole("link")).toHaveAccessibleName(name);
});

// fails if: the dots come after the "@", which keeps the right edge it has alone (#176), or the symbols are read out
it('Mentioned=Yes, Working=Yes puts the working dots before the "@", both hidden from screen readers', () => {
  renderRoom("default", { mentioned: true, working: true });

  const link = screen.getByRole("link");
  const dots = link.querySelector('[data-slot="working-dots"]');
  const at = within(link).getByText("@");
  expect(dots).toHaveAttribute("aria-hidden", "true");
  expect(at).toHaveAttribute("aria-hidden", "true");
  expect(dots?.compareDocumentPosition(at)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

// fails if: on the Room open the "@" or the dots keep the sidebar primary, the colour of the fill they sit on, or the
// dots are not drawn at all
it.each([
  ["default", "text-sidebar-primary", "bg-sidebar-foreground"],
  ["active", "text-sidebar-primary-foreground", "bg-sidebar-primary-foreground"],
] as const)("State=%s draws the @ in %s and three dots in %s", (state, at, dot) => {
  renderRoom(state, { mentioned: true, working: true });

  const link = screen.getByRole("link");
  expect(within(link).getByText("@")).toHaveClass(at);
  const dots = [...link.querySelectorAll('[data-slot="working-dots"] > .working-dot')];
  expect(dots).toHaveLength(3);
  for (const each of dots) expect(each).toHaveClass("size-[5px]", "rounded-full", dot);
});

// fails if: the open Room the person is suspended in keeps the primary fill of an open Room, or its lock, name and
// "No access" are not the dimmed sidebar foreground (design/299-room-access, Work / No access / Room open)
it("State=Active with no access draws the sidebar accent fill and the dimmed sidebar foreground", () => {
  renderRoom("active", { noAccess: true });

  const link = screen.getByRole("link", { name: "Launch plan, no access" });
  expect(link).toHaveAttribute("data-active", "true");
  expect(link).toHaveClass("data-active:bg-sidebar-accent", "data-active:text-sidebar-foreground/64");
  expect(link).not.toHaveClass("data-active:bg-sidebar-primary");
  expect(link.querySelector("svg")).toHaveClass("text-sidebar-foreground/64");
  expect(within(link).getByText("Launch plan")).toHaveClass("text-sidebar-foreground/64");
  expect(within(link).getByText("No access")).toHaveClass("text-sidebar-foreground/64");
});

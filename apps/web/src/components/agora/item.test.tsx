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
  [{ mentioned: true }, "Launch plan Mentioned"],
  [{ working: true }, "Launch plan Agent working"],
  [{ mentioned: true, working: true }, "Launch plan Mentioned"],
  [{}, "Launch plan"],
] as const)("a Room with %o is read as %s", (signals, name) => {
  renderRoom("default", signals);

  expect(screen.getByRole("link")).toHaveAccessibleName(name);
});

// fails if: a mention and working draw two marks, or the icon repeats its name to a screen reader.
it("Mentioned=Yes takes priority over Working=Yes and labels only one mark", () => {
  renderRoom("default", { mentioned: true, working: true });
  const link = screen.getByRole("link");
  expect(within(link).getAllByRole("img")).toHaveLength(1);
  const mark = within(link).getByRole("img", { name: "Mentioned" });
  expect(mark.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(within(link).queryByRole("img", { name: "Agent working" })).toBeNull();
});

// fails if: a selected Room changes the approved mark color or hides the mark on its fill.
it.each(["default", "active"] as const)("State=%s keeps the mention in its approved sidebar token", (state) => {
  renderRoom(state, { mentioned: true, working: true });
  const link = screen.getByRole("link");
  expect(within(link).getByRole("img", { name: "Mentioned" })).toHaveClass("text-(--sidebar-mention)");
  expect(within(link).queryByRole("img", { name: "Agent working" })).toBeNull();
});

// fails if: the open Room the person is suspended in keeps the primary fill of an open Room, or its lock, name and
// "No access" are not the dimmed sidebar foreground (design/299-room-access, Work / No access / Room open)
it("State=Active with no access draws the sidebar accent fill and the dimmed sidebar foreground", () => {
  renderRoom("active", { noAccess: true });

  const link = screen.getByRole("link", { name: "Launch plan No access" });
  expect(link).toHaveAttribute("data-active", "true");
  expect(link).toHaveClass("data-active:bg-sidebar-accent", "data-active:text-sidebar-foreground/64");
  expect(link).not.toHaveClass("data-active:bg-sidebar-primary");
  expect(link.querySelector("svg")).toHaveClass("text-sidebar-foreground/64");
  expect(within(link).getByText("Launch plan")).toHaveClass("text-sidebar-foreground/64");
  expect(within(link).getByRole("img", { name: "No access" })).toHaveClass("text-(--sidebar-muted-foreground)");
});

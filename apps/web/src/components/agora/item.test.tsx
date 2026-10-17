import { fireEvent, render, screen } from "@testing-library/react";
import { Users } from "lucide-react";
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

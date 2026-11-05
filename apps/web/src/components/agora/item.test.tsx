import { fireEvent, render, screen, within } from "@testing-library/react";
import { Hash, Users } from "lucide-react";
import { expect, it, vi } from "vitest";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar";
import { applyAppStyles } from "@/testing/styles.ts";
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

// fails if: the open navigation item loses its active state
it.each([
  ["active", "true"],
  ["default", "false"],
] as const)("State=%s exposes data-active=%s", (state, active) => {
  renderItem(state);

  const link = screen.getByRole("link", { name: "Members" });
  expect(link).toHaveAttribute("data-active", active);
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
  signals: { mentioned?: boolean; working?: boolean; noAccess?: boolean; approval?: boolean },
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

// fails if: a selected Room loses the mention mark or shows a lower priority working mark.
it.each(["default", "active"] as const)("State=%s keeps the mention mark accessible", (state) => {
  renderRoom(state, { mentioned: true, working: true });
  const link = screen.getByRole("link");
  expect(within(link).getByRole("img", { name: "Mentioned" })).toBeInTheDocument();
  expect(within(link).queryByRole("img", { name: "Agent working" })).toBeNull();
});

// fails if: the open Room the person is suspended in loses its current-page or No access signal
it("State=Active with no access announces the current Room and No access", () => {
  renderRoom("active", { noAccess: true });

  const link = screen.getByRole("link", { name: "Launch plan No access" });
  expect(link).toHaveAttribute("data-active", "true");
  expect(link).toHaveAttribute("aria-current", "page");
  expect(within(link).getByRole("img", { name: "No access" })).toBeInTheDocument();
});

// fails if: aligning trailing signals removes their meaning or lets a lower-priority signal replace one needing attention.
it.each([
  [{ noAccess: true, approval: true, mentioned: true, working: true }, "No access"],
  [{ approval: true, mentioned: true, working: true }, "Approval needed"],
  [{ working: true }, "Agent working"],
] as const)("the trailing signal for %o remains %s", (signals, label) => {
  renderRoom("default", signals);
  const link = screen.getByRole("link");
  expect(link).toHaveAccessibleName(`Launch plan ${label}`);
  expect(within(link).getAllByRole("img")).toHaveLength(1);
  expect(within(link).getByRole("img", { name: label })).toBeVisible();
});

// fails if (#900): the row's "…" lies over the text of a row that has one, or takes room from one that does not
it.each([
  [false, "0"],
  [true, "calc(var(--spacing) * 9)"],
])("with room for an action %s, the link's own end padding is %s", (actionRoom, padding) => {
  applyAppStyles();
  render(
    <SidebarProvider>
      <SidebarMenu>
        <Item icon={Users} label="Members" href="/x" onOpen={vi.fn()} {...(actionRoom && { actionRoom })} />
      </SidebarMenu>
    </SidebarProvider>,
  );
  const link = getComputedStyle(screen.getByRole("link", { name: "Members" }));
  expect(link.paddingRight).toBe(padding);
  expect(link.height).toBe("calc(var(--spacing) * 9)");
});

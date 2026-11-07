import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AgentRow } from "./agent-row.tsx";

const row = (props: Partial<Parameters<typeof AgentRow>[0]> = {}) => (
  <ul>
    <AgentRow name="Atlas" archived={false} canRemove={false} busy={false} onRemove={() => undefined} {...props} />
  </ul>
);
const actions = () => screen.getByRole("button", { name: "Actions for Atlas" });
const open = () => fireEvent.keyDown(actions(), { key: "Enter" });

// fails if: a row with nothing to offer still shows an empty menu
it("has no menu when the viewer can do nothing to the agent", () => {
  render(row());
  expect(screen.queryByRole("button")).toBeNull();
});

// fails if: who manages agents loses About or Remove from Room, or Remove from Room stops reading as destructive
it("offers About and Remove from Room in the row's menu, and no loose button", () => {
  const onAbout = vi.fn();
  const onRemove = vi.fn();
  render(row({ canRemove: true, onAbout, onRemove }));
  expect(screen.getAllByRole("button")).toEqual([actions()]);
  open();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["About Atlas", "Remove from Room"]);
  expect(screen.getAllByRole("separator")).toHaveLength(1);
  expect(screen.getByRole("menuitem", { name: "About Atlas" })).toHaveAttribute("data-variant", "default");
  const remove = screen.getByRole("menuitem", { name: "Remove from Room" });
  expect(remove).toHaveAttribute("data-variant", "destructive");
  fireEvent.click(remove);
  expect(onRemove).toHaveBeenCalledTimes(1);
  expect(onAbout).not.toHaveBeenCalled();
});

// fails if: About does not open the agent, or who can't manage agents is offered Remove from Room
it("without the permission to manage, the menu has only About", () => {
  const onAbout = vi.fn();
  render(row({ onAbout }));
  open();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["About Atlas"]);
  expect(screen.queryByRole("separator")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "About Atlas" }));
  expect(onAbout).toHaveBeenCalledTimes(1);
});

// fails if: Remove from Room is missing when it is the only action
it("without About, the menu has only Remove from Room", () => {
  render(row({ canRemove: true }));
  open();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Remove from Room"]);
});

// fails if: the menu opens while a removal is on its way
it("the menu waits while the removal is on its way", () => {
  render(row({ canRemove: true, busy: true }));
  expect(actions()).toBeDisabled();
});

// fails if: the reason of a suspended agent is lost, it is not called unavailable in this Room (#945), or an action comes back below it as a loose button
it("a suspended agent shows the reason as text, with the actions only in the menu", () => {
  render(
    row({ canRemove: true, onAbout: () => undefined, suspended: true, children: <p>Bruno can't read Pricing.</p> }),
  );
  const listed = screen.getByRole("listitem", { name: "Atlas" });
  expect(within(listed).getByText("Unavailable in this Room")).toBeVisible();
  expect(within(listed).getByText("Bruno can't read Pricing.")).toBeVisible();
  expect(within(listed).getAllByRole("button")).toEqual([actions()]);
});

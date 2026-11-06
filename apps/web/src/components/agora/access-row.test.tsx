import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AccessRow } from "./access-row.tsx";

// fails if: either role cannot be selected, sends the wrong role, or loses its accessible label
it.each(["reader", "maintainer"] as const)("changes a person's role from %s and removes them", (role) => {
  const changes: string[] = [];
  render(
    <AccessRow
      kind="person"
      name="Bruno"
      email="bruno@acme.test"
      detail="Given by Ana"
      accessRole={role}
      onRoleChange={(next) => changes.push(next)}
      onRemove={() => changes.push("remove")}
      busy={false}
    />,
  );
  const select = screen.getByRole("combobox", { name: "Role for Bruno" });
  expect(select).toHaveValue(role);
  expect(select).toBeEnabled();
  expect(screen.getByRole("option", { name: "Reader" })).toHaveValue("reader");
  expect(screen.getByRole("option", { name: "Maintainer" })).toHaveValue("maintainer");
  fireEvent.change(select, { target: { value: "maintainer" } });
  fireEvent.change(select, { target: { value: "reader" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(changes).toEqual(["maintainer", "reader", "remove"]);
});
// fails if: Owners or legacy grants expose a role control, or a busy person may change access
it("keeps Owners and legacy grants without a role control and disables busy changes", () => {
  const { rerender } = render(<AccessRow kind="owner" name="Ana" email="ana@acme.test" />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Owners always have access")).toBeVisible();
  rerender(
    <AccessRow
      kind="person"
      name="Bruno"
      email="bruno@acme.test"
      detail="Given by Ana"
      onRoleChange={() => undefined}
      onRemove={() => undefined}
      busy={false}
    />,
  );
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
  rerender(
    <AccessRow
      kind="person"
      name="Bruno"
      email="bruno@acme.test"
      detail="Given by Ana"
      accessRole="reader"
      onRoleChange={() => undefined}
      onRemove={() => undefined}
      busy
    />,
  );
  expect(screen.getByRole("combobox", { name: "Role for Bruno" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
});

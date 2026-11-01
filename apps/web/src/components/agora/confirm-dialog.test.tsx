import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { RowMenu } from "./row-menu.tsx";

/**
 * A list whose rows are removed through their "Actions for…" menu after an Alert dialog, as Library and Manage do it:
 * the dialog opens by state from a menu item, and confirming takes the row, and its menu, away.
 */
function Harness() {
  const [rows, setRows] = useState(["Atlas", "Scout"]);
  const [menu, setMenu] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  return (
    <>
      <h1>Agents</h1>
      <ul aria-label="Agents">
        {rows.map((row) => (
          <li key={row} aria-label={row}>
            <RowMenu label={row} open={menu === row} onOpenChange={(open) => setMenu(open ? row : null)} busy={false}>
              <DropdownMenuItem onSelect={() => setRemoving(row)}>Remove</DropdownMenuItem>
            </RowMenu>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing ?? ""}?`}
        description="It leaves the list."
        confirmLabel="Remove"
        submittingLabel="Removing…"
        submittingText="Removing…"
        onConfirm={() => {
          setRows((current) => current.filter((row) => row !== removing));
          setRemoving(null);
        }}
        submitting={false}
        submitError={null}
      />
    </>
  );
}

const alert = () => screen.getByRole("alertdialog", { name: "Remove Atlas?" });

/** Opens the row menu and picks Remove from the keyboard: Enter on the "…", Enter on the item. */
function removeFromMenu() {
  const menu = screen.getByRole("button", { name: "Actions for Atlas" });
  menu.focus();
  fireEvent.keyDown(menu, { key: "Enter" });
  const item = screen.getByRole("menuitem", { name: "Remove" });
  expect(item).toHaveFocus();
  fireEvent.keyDown(item, { key: "Enter" });
  expect(within(alert()).getByRole("button", { name: "Cancel" })).toHaveFocus();
}

/** The confirmation opened by a plain button, by state, as Manage opens "Remove Bea from the workspace?". */
function ButtonHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Remove Atlas
      </button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Remove Atlas?"
        description="It leaves the list."
        confirmLabel="Remove"
        submittingLabel="Removing…"
        submittingText="Removing…"
        onConfirm={() => undefined}
        submitting={false}
        submitError={null}
      />
    </>
  );
}

// fails if: closing the confirmation leaves the focus on the page's body instead of the button that opened it
it.each([
  { how: "Esc", close: () => fireEvent.keyDown(alert(), { key: "Escape" }) },
  { how: "Cancel", close: () => fireEvent.click(within(alert()).getByRole("button", { name: "Cancel" })) },
  { how: "The X", close: () => fireEvent.click(within(alert()).getByRole("button", { name: "Close" })) },
])("$how gives the focus back to the button that opened the confirmation", async ({ close }) => {
  render(<ButtonHarness />);
  const opener = screen.getByRole("button", { name: "Remove Atlas" });
  opener.focus();
  fireEvent.click(opener);
  expect(within(alert()).getByRole("button", { name: "Cancel" })).toHaveFocus();

  close();

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(opener).toHaveFocus());
});

// fails if: confirming a removal, which takes the row and its menu away, leaves the focus on the body
it("confirming a removal from the row menu leaves the focus on the list's title", async () => {
  render(<Harness />);
  removeFromMenu();

  fireEvent.click(within(alert()).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByRole("listitem", { name: "Atlas" })).toBeNull();
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Agents" })).toHaveFocus());
});

// fails if: a removal refused because the object is in use still offers the action, keeps Cancel, or does not say why
it("refused because the object is in use, the Alert says why, takes the action away and offers Close", () => {
  const closed: string[] = [];
  render(
    <ConfirmDialog
      open
      onClose={() => closed.push("closed")}
      title="Remove Product docs?"
      description="Nobody can use it anymore."
      confirmLabel="Remove"
      submittingLabel="Removing…"
      submittingText="Removing Product docs…"
      onConfirm={() => closed.push("confirmed")}
      submitting={false}
      submitError={null}
      refusal="Product docs is in 2 Rooms, so it wasn't removed."
    />,
  );
  const dialog = screen.getByRole("alertdialog", { name: "Remove Product docs?" });

  expect(within(dialog).getByRole("alert")).toHaveTextContent("Product docs is in 2 Rooms, so it wasn't removed.");
  expect(within(dialog).queryByRole("button", { name: "Remove" })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
  // Cancel turned into Close, beside the X, and it has the focus.
  const [close] = within(dialog).getAllByRole("button", { name: "Close" });
  expect(close).toHaveFocus();
  if (close) fireEvent.click(close);
  expect(closed).toEqual(["closed"]);
});

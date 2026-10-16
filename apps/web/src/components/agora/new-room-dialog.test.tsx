import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { NewRoomDialog } from "./new-room-dialog.tsx";

/** The dialog as Work uses it: a button opens it, and closing it hides it. */
function Harness({ onCreate }: { onCreate: (name: string) => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <NewRoomDialog open={open} onClose={() => setOpen(false)} onCreate={onCreate} />
    </>
  );
}

function renderDialog(onCreate: (name: string) => Promise<string | null> = async () => null) {
  const created: string[] = [];
  render(
    <Harness
      onCreate={(name) => {
        created.push(name);
        return onCreate(name);
      }}
    />,
  );
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Open" }));
  open();
  return { created, open };
}

const dialog = () => screen.getByRole("dialog", { name: "New room" });
const nameField = () => screen.getByRole("textbox", { name: "Name" });
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });
/** A click on the dimmed page around the dialog, as Radix sees it: a pointer down and then the click. */
async function clickOutside() {
  // Radix starts listening for outside pointers one task after the dialog opens; a click before that is ignored.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const overlay = document.querySelector('[data-slot="dialog-overlay"]');
  if (!overlay) throw new Error("expected the dialog overlay");
  fireEvent.pointerDown(overlay, { button: 0 });
  fireEvent.click(overlay, { button: 0 });
}

// fails if: the counter shows before 70 characters, or not from 70 on
it("the hint shows the n/80 counter from 70 characters on", () => {
  renderDialog();

  expect(screen.getByText("Up to 80 characters.")).toBeVisible();
  type("A".repeat(69));
  expect(screen.getByText("Up to 80 characters.")).toBeVisible();
  type("A".repeat(70));
  expect(screen.getByText("Up to 80 characters. (70/80)")).toBeVisible();
});

// fails if: a refused name loses what was typed, does not say why, or reaches Work to be created
it("refuses a blank name and one over 80 characters, saying why and keeping the text", () => {
  const { created } = renderDialog();

  type("   ");
  fireEvent.click(within(dialog()).getByRole("button", { name: "Create room" }));
  expect(within(dialog()).getByText("Enter a name for the Room.")).toBeVisible();
  expect(nameField()).toHaveValue("   ");
  expect(nameField()).toHaveAttribute("aria-invalid", "true");

  const tooLong = "A".repeat(81);
  type(tooLong);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Create room" }));
  expect(within(dialog()).getByText("Use at most 80 characters for the Room name. (81/80)")).toBeVisible();
  expect(nameField()).toHaveValue(tooLong);
  expect(created).toEqual([]);
});

// fails if: the field does not start focused, ready to type
it("opens with the name field focused", () => {
  renderDialog();

  expect(nameField()).toHaveFocus();
});

// fails if: the X, Esc or Cancel keep the dialog open when something was typed
it.each([
  { how: "The X", close: () => fireEvent.click(within(dialog()).getByRole("button", { name: "Close" })) },
  { how: "Esc", close: () => fireEvent.keyDown(dialog(), { key: "Escape" }) },
  { how: "Cancel", close: () => fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" })) },
])("$how closes the dialog even with a name typed, and it opens empty again", async ({ close }) => {
  const { created, open } = renderDialog();
  type("Launch plan");

  close();

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  open();
  expect(nameField()).toHaveValue("");
  expect(created).toEqual([]);
});

// fails if: a click outside throws away what was typed, or does not close an empty dialog
it("a click outside closes the dialog only while nothing was typed", async () => {
  renderDialog();
  type("Launch plan");

  await clickOutside();
  expect(dialog()).toBeVisible();
  expect(nameField()).toHaveValue("Launch plan");

  type("");
  await clickOutside();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: the dialog can be closed or submitted twice while the Room is being created
it("while creating, says so and neither Cancel, Esc nor a second submit go through", async () => {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const { created } = renderDialog(() => promise);
  type("Launch plan");

  fireEvent.click(within(dialog()).getByRole("button", { name: "Create room" }));

  expect(await screen.findByText("Creating…")).toBeVisible();
  expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(within(dialog()).getByRole("button", { name: "Create room" })).toBeDisabled();
  fireEvent.keyDown(dialog(), { key: "Escape" });
  fireEvent.submit(nameField());
  expect(dialog()).toBeVisible();
  expect(created).toEqual(["Launch plan"]);

  resolve(null);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: the X closes the dialog, or can be pressed, while the Room is being created (docs/DESIGN.md, "Enviando")
it("while creating, the X waits for the answer", async () => {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  renderDialog(() => promise);
  type("Launch plan");

  fireEvent.click(within(dialog()).getByRole("button", { name: "Create room" }));

  expect(await screen.findByText("Creating…")).toBeVisible();
  const x = within(dialog()).getByRole("button", { name: "Close" });
  expect(x).toBeDisabled();
  fireEvent.click(x);
  expect(dialog()).toBeVisible();

  resolve(null);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

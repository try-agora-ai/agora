import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { FormDialog } from "./form-dialog.tsx";

/** A Form dialog opened by state, as every screen opens it: no Radix trigger knows the button. */
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        New thing
      </button>
      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title="New thing"
        description="Name the thing."
        submitLabel="Create"
        onSubmit={() => undefined}
        submittingText="Creating…"
        submitting={false}
        dirty={false}
        submitError={null}
      >
        <input aria-label="Name" />
      </FormDialog>
    </>
  );
}

const dialog = () => screen.getByRole("dialog", { name: "New thing" });

// fails if: closing the dialog leaves the focus on the page's body instead of the button that opened it
it.each([
  { how: "Esc", close: () => fireEvent.keyDown(dialog(), { key: "Escape" }) },
  { how: "Cancel", close: () => fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" })) },
  { how: "The X", close: () => fireEvent.click(within(dialog()).getByRole("button", { name: "Close" })) },
])("$how gives the focus back to the button that opened the dialog", async ({ close }) => {
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "New thing" });
  opener.focus();
  fireEvent.click(opener);
  expect(within(dialog()).getByRole("textbox", { name: "Name" })).toHaveFocus();

  close();

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(opener).toHaveFocus());
});

// fails if: the button that closes without submitting does not take the name it is given, or a dialog with nothing to
// submit does not say Close
it.each([
  [{ cancelLabel: "Not now" }, ["Not now", "Create"]],
  [{}, ["Cancel", "Create"]],
  [{ closeOnly: true }, ["Close"]],
])("with %j the footer reads %j", (props, labels) => {
  render(
    <FormDialog
      open
      onClose={() => undefined}
      title="Done"
      description="It is done."
      submitLabel="Create"
      onSubmit={() => undefined}
      submittingText=""
      submitting={false}
      dirty={false}
      submitError={null}
      {...props}
    >
      <p>Body</p>
    </FormDialog>,
  );
  const footer = within(screen.getByRole("dialog")).getByText("Body").parentElement?.lastElementChild;
  expect(
    within(footer as HTMLElement)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(labels);
});

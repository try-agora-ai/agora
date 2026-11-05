import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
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

// fails if: the button beside the main action does not say what it was given, Cancel when nothing, or Close alone when
// there is nothing to submit (#738: Back over a catalog)
it.each([
  { props: {}, buttons: ["Cancel", "Create", "Close"] },
  { props: { cancelLabel: "Back" }, buttons: ["Back", "Create", "Close"] },
  { props: { closeOnly: true, cancelLabel: "Back" }, buttons: ["Close", "Close"] },
])("its footer says $buttons", ({ props, buttons }) => {
  render(
    <FormDialog
      open
      onClose={() => undefined}
      title="New thing"
      description="Name the thing."
      submitLabel="Create"
      onSubmit={() => undefined}
      submittingText="Creating…"
      submitting={false}
      dirty={false}
      submitError={null}
      {...props}
    >
      <input aria-label="Name" />
    </FormDialog>,
  );

  // The X is a button too, named Close; the footer's are the others, in order.
  const footer = within(dialog())
    .getAllByRole("button")
    .filter((button) => button.textContent !== "");
  expect(footer.map((button) => button.textContent)).toEqual(buttons);
});

// fails if: a long review pushes its confirmation outside the viewport or scrolls the actions away with the content
it("a long review bounds its surface and scrolls only the content between the heading and actions", () => {
  applyAppStyles();
  render(
    <FormDialog
      open
      onClose={() => undefined}
      title="Review agent"
      description="Confirm the configuration."
      submitLabel="Create agent"
      onSubmit={() => undefined}
      submittingText="Creating…"
      submitting={false}
      submitError={null}
    >
      <p>{"Long instructions. ".repeat(200)}</p>
    </FormDialog>,
  );
  const review = screen.getByRole("dialog", { name: "Review agent" });
  expect(getComputedStyle(review).maxHeight).toBe("85dvh");
  const content = within(review).getByText(/^Long instructions/).parentElement;
  if (!content) throw new Error("The review has no content container.");
  expect(getComputedStyle(content).overflowY).toBe("auto");
  expect(content).not.toContainElement(within(review).getByRole("heading", { name: "Review agent" }));
  expect(content).not.toContainElement(within(review).getByRole("button", { name: "Create agent" }));
});

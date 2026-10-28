import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { InvitePeopleDialog } from "./invite-people-dialog.tsx";

function renderDialog() {
  const invited: string[] = [];
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <InvitePeopleDialog
          open={open}
          onClose={() => setOpen(false)}
          workspaceName="Acme"
          memberEmails={[]}
          pendingEmails={[]}
          invite={async (email) => {
            invited.push(email);
            return { kind: "sent" };
          }}
          onInvited={() => undefined}
        />
      </>
    );
  }
  render(<Harness />);
  return { invited };
}

// fails if: an empty text field disables the action instead of explaining what is missing on submit
it("keeps Send invites enabled with no emails", () => {
  renderDialog();

  expect(screen.getByRole("button", { name: "Send invites" })).toBeEnabled();
});

// fails if: empty submission closes the dialog, calls invite, omits the field error, or leaves focus on the action
it("explains an empty submission below Emails and focuses the field without inviting anyone", async () => {
  const { invited } = renderDialog();
  const send = screen.getByRole("button", { name: "Send invites" });
  const field = screen.getByRole("textbox", { name: "Emails" });
  send.focus();
  fireEvent.click(send);

  expect(await screen.findByRole("alert")).toHaveTextContent("Enter at least one email.");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription("Enter at least one email.");
  expect(field).toHaveFocus();
  expect(field.parentElement).toHaveClass("border-destructive");
  expect(invited).toEqual([]);
});

// fails if: correcting the empty field leaves a stale error or invalid state beside the email
it("clears the empty error as an email is typed", () => {
  renderDialog();
  const field = screen.getByRole("textbox", { name: "Emails" });
  fireEvent.click(screen.getByRole("button", { name: "Send invites" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter at least one email.");

  fireEvent.change(field, { target: { value: "helena@acme.com" } });

  expect(screen.queryByRole("alert")).toBeNull();
  expect(field).toHaveAttribute("aria-invalid", "false");
  expect(field).toHaveValue("helena@acme.com");
});

// fails if: an empty submission leaves its validation error behind when the dialog is reopened
it("opens without the previous empty error after Cancel", () => {
  renderDialog();
  fireEvent.click(screen.getByRole("button", { name: "Send invites" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter at least one email.");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Open" }));

  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Emails" })).toHaveAttribute("aria-invalid", "false");
});

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { InviteOnly } from "./InviteOnly.tsx";

const props = {
  email: "ana@acme.test",
  waitlisted: false,
  onJoinWaitlist: async () => true,
  onSignOut: async () => null,
};

// fails if: a person without a sign-up invite sees the form to create a workspace, or no way to ask for one (#1074)
it("without a sign-up invite, says Ágora is invite-only and offers the waitlist", () => {
  render(<InviteOnly {...props} status="signup_invite_required" />);

  expect(screen.getByRole("heading", { level: 2, name: "Agora is invite-only for now" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Workspace name" })).toBeNull();
  expect(screen.getByRole("button", { name: "Join the waitlist" })).toBeEnabled();
  expect(screen.getByText("Invited to a workspace? Open the link in your invite email to join it.")).toBeVisible();
});

// fails if: an expired or revoked sign-up invite is shown as if there had never been one (#1074)
it.each([
  { status: "signup_invite_expired" as const, title: "Your invite has expired" },
  { status: "signup_invite_revoked" as const, title: "Your invite was withdrawn" },
])("$status: $title", ({ status, title }) => {
  render(<InviteOnly {...props} status={status} />);

  expect(screen.getByRole("heading", { level: 2, name: title })).toBeVisible();
  expect(screen.getByRole("button", { name: "Join the waitlist" })).toBeVisible();
});

// fails if: joining the waitlist gives no answer, or can be pressed again after it worked (#1074)
it("after joining the waitlist, says the request was kept", async () => {
  render(<InviteOnly {...props} status="signup_invite_required" />);

  fireEvent.click(screen.getByRole("button", { name: "Join the waitlist" }));

  expect(
    await screen.findByText("You're on the waitlist. We'll email ana@acme.test when your invite is ready."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Join the waitlist" })).toBeNull();
});

// fails if: a person already on the waitlist is offered to join it again (#1074)
it("a person already on the waitlist sees it, without the button", () => {
  render(<InviteOnly {...props} status="signup_invite_required" waitlisted />);

  expect(
    screen.getByText("You're on the waitlist. We'll email ana@acme.test when your invite is ready."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Join the waitlist" })).toBeNull();
});

// fails if: a failed request to the waitlist looks like it worked (#1074)
it("when joining the waitlist fails, says so and lets the person try again", async () => {
  render(<InviteOnly {...props} status="signup_invite_required" onJoinWaitlist={async () => false} />);

  fireEvent.click(screen.getByRole("button", { name: "Join the waitlist" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't join the waitlist. Try again.");
  expect(screen.getByRole("button", { name: "Join the waitlist" })).toBeEnabled();
});

import { AcceptInviteBody, EmailSignInBody, InviteTokenBody } from "@agora/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, USER, WORKSPACE } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const NO_WORKSPACE = { status: 200, body: { user: USER, workspace: null } };
const JOINED = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const PREVIEW = "POST /api/invites/preview";
const ACCEPT = "POST /api/invites/accept";
const INVITE = { status: 200, body: { workspaceName: "Acme", inviterName: "Ana Souza", nameRequired: false } };
const refused = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code },
});
const LINK = "/invite#token=tok_123";

// fails if: a person without a session is not told why to sign in, or the token travels in the address to the login
it("signed out, the invite link asks to sign in with the invited address and comes back to the invite without the token", async () => {
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED }, LINK);

  expect(await screen.findByRole("note")).toHaveTextContent(
    "You've been invited to a workspace on Agora. Sign in with the email address the invite was sent to.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

  expect(visited).toEqual(["/api/auth/sign-in/google?returnTo=%2Finvite"]);
  expect(window.location.hash).toBe("");
});

// fails if: the screen does not say who invited and to which workspace, or Join workspace does not join and open it
it("signed in, shows who invited to which workspace, and Join workspace joins and opens it", async () => {
  const { api } = renderApp(
    {
      "/api/me": [NO_WORKSPACE, JOINED],
      [PREVIEW]: INVITE,
      [ACCEPT]: { status: 200, body: WORKSPACE },
      "/api/rooms": NO_ROOMS,
    },
    LINK,
  );

  expect(await screen.findByRole("heading", { name: "Acme" })).toBeVisible();
  expect(screen.getByText("Ana Souza invited you to join")).toBeVisible();
  // #706: the invite is a screen of the chunk outside Work, in as the session was read: no skeleton on the way.
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(screen.getByText("You'll join as").nextSibling).toHaveTextContent("Member");
  expect(screen.getByText("Signed in as").nextSibling).toHaveTextContent("ada@example.com");
  expect(screen.getByText("You're not part of Acme until you join.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  expect(window.location.pathname).toBe("/");
  expect(api.bodies.map((body) => InviteTokenBody.parse(body))).toEqual([{ token: "tok_123" }, { token: "tok_123" }]);
});

// fails if: an account without a name joins without giving one, the name field shows for an account that has one,
// or the typed name does not reach the API (#1080)
it("an account without a name gives it before Join workspace, and the name goes with the acceptance", async () => {
  const { api } = renderApp(
    {
      "/api/me": [NO_WORKSPACE, JOINED],
      [PREVIEW]: { status: 200, body: { ...INVITE.body, nameRequired: true } },
      [ACCEPT]: { status: 200, body: WORKSPACE },
      "/api/rooms": NO_ROOMS,
    },
    LINK,
  );

  const field = await screen.findByRole("textbox", { name: "Your name" });
  expect(screen.getByText("How people will see you in Acme.")).toBeVisible();
  fireEvent.change(field, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Enter your name.");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(api.bodies).toHaveLength(1);

  fireEvent.change(field, { target: { value: " Grace Hopper " } });
  fireEvent.click(screen.getByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  expect(AcceptInviteBody.parse(api.bodies[1])).toEqual({ token: "tok_123", name: "Grace Hopper" });
});

// fails if: the API asks a name the preview did not, and the screen fails instead of asking it
it("when the acceptance answers name_required, the screen asks the name instead of failing", async () => {
  renderApp({ "/api/me": NO_WORKSPACE, [PREVIEW]: INVITE, [ACCEPT]: refused(422, "name_required") }, LINK);

  expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("textbox", { name: "Your name" })).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveTextContent("Enter your name.");
});

// fails if: coming back from the login loses the invite
it("back from the login at /invite, the invite opened before the login is shown", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED }, LINK);
  await screen.findByRole("note");
  cleanup();

  const { api } = renderApp({ "/api/me": NO_WORKSPACE, [PREVIEW]: INVITE }, "/invite");

  expect(await screen.findByRole("heading", { name: "Acme" })).toBeVisible();
  expect(InviteTokenBody.parse(api.bodies[0])).toEqual({ token: "tok_123" });
});

// fails if: a new sign-in link asked from the expired-link page loses the invite opened before
it("a new link asked after an expired sign-in link still comes back to the invite", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED }, LINK);
  await screen.findByRole("note");
  cleanup();

  const { api, visited } = renderApp(
    { "/api/me": UNAUTHENTICATED, "POST /api/auth/email-link": { status: 204, body: null } },
    "/sign-in?error=INVALID_TOKEN",
  );
  expect(await screen.findByRole("heading", { name: "This sign-in link has expired" })).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "ada@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Email me a new link" }));

  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(EmailSignInBody.parse(api.bodies.at(-1))).toEqual({ email: "ada@example.com", returnTo: "/invite" });
  fireEvent.click(screen.getByRole("button", { name: "Use a different email" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));
  expect(visited).toEqual(["/api/auth/sign-in/google?returnTo=%2Finvite"]);
});

// fails if: a link that cannot be used shows the join button, or the same message for every reason
it.each([
  {
    reply: refused(404, "not_found"),
    title: "This invite link isn't valid",
    text: "The link may be incomplete. Open it again from the email, or ask the person who invited you for a new invite.",
    action: "Go to Agora",
  },
  {
    reply: refused(410, "invite_expired"),
    title: "This invite has expired",
    text: "Invites last 7 days. Ask the person who invited you to send it again.",
    action: "Go to Agora",
  },
  {
    reply: refused(410, "invite_revoked"),
    title: "This invite was withdrawn",
    text: "The invite is no longer valid. If you still need to join, ask an Owner of the workspace to invite you again.",
    action: "Go to Agora",
  },
  {
    reply: refused(409, "invite_accepted"),
    title: "This invite was already used",
    text: "Each invite works once. If you joined the workspace, open it from Agora.",
    action: "Open Agora",
  },
  {
    reply: refused(403, "invite_email_mismatch"),
    title: "This invite is for another email",
    text: "You're signed in as ada@example.com. Sign in with the email address the invite was sent to.",
    action: "Sign in with another account",
  },
  {
    reply: refused(409, "already_in_workspace"),
    title: "You're already in a workspace",
    text: "Each person belongs to one workspace on Agora, and you already have one.",
    action: "Open Agora",
  },
])("a link answered $reply.body.code shows “$title” and no Join workspace", async ({ reply, title, text, action }) => {
  renderApp({ "/api/me": NO_WORKSPACE, [PREVIEW]: reply }, LINK);

  expect(await screen.findByRole("heading", { name: title })).toBeVisible();
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByRole("button", { name: action })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Join workspace" })).toBeNull();
});

// fails if: the invite page without a token asks the API, or shows anything but an invalid link
it("the invite address without a token is an invalid link, without asking the API", async () => {
  const { api } = renderApp({ "/api/me": NO_WORKSPACE }, "/invite");

  expect(await screen.findByRole("heading", { name: "This invite link isn't valid" })).toBeVisible();
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a session signed in with another address cannot switch accounts and come back to the invite
it("Sign in with another account ends the session and shows the sign-in page for the invite", async () => {
  const { api } = renderApp(
    {
      "/api/me": NO_WORKSPACE,
      [PREVIEW]: refused(403, "invite_email_mismatch"),
      "POST /api/auth/sign-out": { status: 200, body: { success: true } },
    },
    LINK,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Sign in with another account" }));

  expect(await screen.findByRole("note")).toHaveTextContent("Sign in with the email address the invite was sent to.");
  expect(api.requests).toContain("POST /api/auth/sign-out");
});

// fails if: an address the provider did not confirm leaves the person stuck, instead of offering the email link
it("an address the provider did not confirm offers the email link, back to the invite", async () => {
  const { api } = renderApp(
    {
      "/api/me": NO_WORKSPACE,
      [PREVIEW]: refused(403, "email_unverified"),
      "POST /api/auth/email-link": { status: 204, body: null },
    },
    LINK,
  );

  expect(await screen.findByRole("heading", { name: "Confirm your email to join" })).toBeVisible();
  expect(
    screen.getByText(
      "Your account didn't confirm ada@example.com. Sign in with an email link to confirm it, then join the workspace.",
    ),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(EmailSignInBody.parse(api.bodies.at(-1))).toEqual({ email: "ada@example.com", returnTo: "/invite" });
});

// fails if: a failed Join workspace is silent, or the button never comes back
it("when joining fails, says so and Join workspace can be tried again", async () => {
  let answer: (reply: Error) => void = () => undefined;
  renderApp(
    {
      "/api/me": NO_WORKSPACE,
      [PREVIEW]: INVITE,
      [ACCEPT]: [new Promise<Error>((resolve) => (answer = resolve)), refused(410, "invite_revoked")],
    },
    LINK,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("button", { name: "Joining…" })).toBeDisabled();
  answer(new TypeError("Failed to fetch"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't join Acme. Check your connection and try again.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Join workspace" }));

  expect(await screen.findByRole("heading", { name: "This invite was withdrawn" })).toBeVisible();
});

// fails if: Go to Agora keeps the person on the invite
it("Go to Agora leaves the invite for the home", async () => {
  renderApp({ "/api/me": NO_WORKSPACE, [PREVIEW]: refused(404, "not_found") }, LINK);

  fireEvent.click(await screen.findByRole("button", { name: "Go to Agora" }));

  expect(await screen.findByRole("heading", { name: "Create workspace" })).toBeVisible();
  await waitFor(() => expect(window.location.pathname).toBe("/"));
});

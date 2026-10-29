import { EmailSignInBody } from "@agora/contracts";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const LINK = "POST /api/auth/email-link";
const SENT = { status: 204, body: null };

function askForLink(email: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: /^Email me a/ }));
}

// fails if: an incomplete address goes to the API, or the person is not told what to fix
it("an incomplete email is refused on the page, without calling the API", async () => {
  const { api } = renderApp({ "/api/me": UNAUTHENTICATED });
  await screen.findByRole("textbox", { name: "Email" });

  askForLink("joao@acme");

  expect(await screen.findByText("Enter a full email address, like name@company.com.")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveAttribute("aria-invalid", "true");
  expect(writes(api.requests)).toEqual([]);
});

// fails if: the link is not asked for the address typed, loses the page being opened, or the person is not told to check
it("Email me a sign-in link sends the link to the address and says to check the email", async () => {
  let answer: (reply: typeof SENT) => void = () => undefined;
  const { api } = renderApp(
    { "/api/me": UNAUTHENTICATED, [LINK]: [new Promise((resolve) => (answer = resolve)), SENT] },
    "/rooms/42",
  );
  await screen.findByRole("textbox", { name: "Email" });

  askForLink("  Joao@Acme.com ");
  expect(await screen.findByRole("button", { name: "Sending link…" })).toBeDisabled();
  answer(SENT);

  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(
    screen.getByText("We sent a sign-in link to joao@acme.com. It works once and expires in 10 minutes."),
  ).toBeVisible();
  expect(EmailSignInBody.parse(api.bodies[0])).toEqual({ email: "joao@acme.com", returnTo: "/rooms/42" });
  fireEvent.click(screen.getByRole("button", { name: "resend the link" }));
  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(api.requests.filter((request) => request === LINK)).toHaveLength(2);
});

// fails if: "Use a different email" does not bring the form back
it("Use a different email goes back to the sign-in page", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED, [LINK]: SENT });
  await screen.findByRole("textbox", { name: "Email" });
  askForLink("joao@acme.com");

  fireEvent.click(await screen.findByRole("button", { name: "Use a different email" }));

  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("");
});

// fails if: too many requests are shown as a link sent
it("when the API refuses for too many requests, says to wait", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED, [LINK]: { status: 429, body: null } });
  await screen.findByRole("textbox", { name: "Email" });

  askForLink("joao@acme.com");

  expect(await screen.findByRole("alert")).toHaveTextContent("Too many sign-in attempts. Wait a minute and try again.");
  expect(screen.queryByRole("heading", { name: "Check your email" })).toBeNull();
});

// fails if: an expired or used link reads as a generic failure, or offers no way to get a new one
it("back from an expired link, says so and emails a new one", async () => {
  const { api } = renderApp({ "/api/me": UNAUTHENTICATED, [LINK]: SENT }, "/sign-in?error=INVALID_TOKEN");

  expect(await screen.findByRole("heading", { name: "This sign-in link has expired" })).toBeVisible();
  expect(
    screen.getByText("Sign-in links work once and expire after 10 minutes. Get a new one to continue."),
  ).toBeVisible();
  askForLink("joao@acme.com");

  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(EmailSignInBody.parse(api.bodies[0])).toEqual({ email: "joao@acme.com", returnTo: "/" });
});

// fails if: the expired page asks again for the address the link was sent to, or keeps it after the person signed in
it("back from an expired link, the address the link went to is already filled in until the person signs in", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED, [LINK]: SENT });
  await screen.findByRole("textbox", { name: "Email" });
  askForLink("joao@acme.com");
  await screen.findByRole("heading", { name: "Check your email" });
  cleanup();

  renderApp({ "/api/me": UNAUTHENTICATED }, "/sign-in?error=INVALID_TOKEN");
  expect(await screen.findByRole("textbox", { name: "Email" })).toHaveValue("joao@acme.com");
  cleanup();

  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });
  await screen.findByRole("list", { name: "Rooms" });
  cleanup();

  renderApp({ "/api/me": UNAUTHENTICATED }, "/sign-in?error=INVALID_TOKEN");
  expect(await screen.findByRole("textbox", { name: "Email" })).toHaveValue("");
});

// fails if: the expired page traps the person away from the other ways in
it("Back to sign in leaves the expired page for the sign-in page", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED }, "/sign-in?error=INVALID_TOKEN");

  fireEvent.click(await screen.findByRole("button", { name: "Back to sign in" }));

  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "This sign-in link has expired" })).toBeNull();
});

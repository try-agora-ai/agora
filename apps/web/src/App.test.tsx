import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import App from "./App.tsx";
import { createApiClient } from "./lib/api.ts";
import { fakeApiFetch } from "./testing/fake-api.ts";

const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const WORKSPACE = { id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Acme", slug: "acme-1a2b3c" };
const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const SIGNED_IN = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } };
const FIRST_ACCESS = { status: 200, body: { user: USER, workspace: null } };

function renderApp(routes: Parameters<typeof fakeApiFetch>[0], path = "/") {
  const api = fakeApiFetch(routes);
  const visited: string[] = [];
  const url = new URL(path, "http://web.test");
  render(
    <App
      client={createApiClient({ fetch: api.fetch })}
      location={{ pathname: url.pathname, search: url.search }}
      navigate={(to) => visited.push(to)}
    />,
  );
  return { api, visited };
}

const noCredentialFields = () => {
  expect(document.querySelectorAll('input[type="password"], input[type="email"]')).toHaveLength(0);
  expect(screen.queryByLabelText(/email|password/i)).toBeNull();
};

// fails if: a person without a session does not see the sign-in page with both providers and no credential field
it("without a session shows the sign-in page with Google and Microsoft, and asks for no email or password", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  expect(await screen.findByRole("heading", { name: "Ágora" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  noCredentialFields();
});

// fails if: the buttons do not start the login with the provider, or lose the page the person was opening
it.each([
  { button: "Continue with Google", provider: "google" },
  { button: "Continue with Microsoft", provider: "microsoft" },
])("$button starts the login and asks to come back to the page that was being opened", async ({ button, provider }) => {
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED }, "/rooms/42?tab=files");

  fireEvent.click(await screen.findByRole("button", { name: button }));

  expect(visited).toEqual([`/api/auth/sign-in/${provider}?returnTo=${encodeURIComponent("/rooms/42?tab=files")}`]);
});

// fails if: coming back from a failed login shows nothing, or the sign-in page itself becomes the page to return to
it.each([
  { error: "access_denied", message: "Sign-in was cancelled. Choose an account to continue." },
  { error: "rate_limited", message: "Too many sign-in attempts. Wait a minute and try again." },
  { error: "invalid_code", message: "Sign-in didn't finish. Try again." },
])("back from the provider with error=$error, says so on the sign-in page", async ({ error, message }) => {
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED }, `/sign-in?error=${error}`);

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(visited).toEqual(["/api/auth/sign-in/google?returnTo=%2F"]);
});

// fails if: a signed-in person does not land on the home of their workspace
it("with a session and a workspace shows the workspace home", async () => {
  renderApp({ "/api/me": SIGNED_IN });

  expect(await screen.findByRole("heading", { name: "Acme" })).toBeVisible();
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  expect(screen.getByText("Owner")).toBeVisible();
  noCredentialFields();
});

// fails if: the first access does not offer to create the workspace, or creating it does not lead to its home
it("on the first access asks for the workspace name, creates it and shows its home", async () => {
  const { api } = renderApp({
    "/api/me": [FIRST_ACCESS, SIGNED_IN],
    "POST /api/workspaces": { status: 201, body: WORKSPACE },
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "  Acme  " } });
  noCredentialFields();
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("heading", { name: "Acme" })).toBeVisible();
  expect(api.bodies).toEqual([{ name: "  Acme  " }]);
});

// fails if: a blank name is sent to the API, or the person is not told what to fix
it("a blank workspace name is refused on the page with a clear message, without calling the API", async () => {
  const { api } = renderApp({ "/api/me": FIRST_ACCESS });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name for the workspace.");
  expect(api.requests).toEqual(["GET /api/me"]);
});

// fails if: a refusal from the API is swallowed instead of shown
it("a name the API refuses shows the API's message", async () => {
  renderApp({
    "/api/me": FIRST_ACCESS,
    "POST /api/workspaces": {
      status: 400,
      body: {
        type: "about:blank",
        title: "Invalid request",
        status: 400,
        code: "validation_failed",
        detail: "name: Use at most 80 characters for the workspace name.",
      },
    },
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Use at most 80 characters for the workspace name.");
});

// fails if: signing out does not end the session on the server, or leaves the home on screen
it("Sign out ends the session on the server and shows the sign-in page", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "POST /api/auth/sign-out": { status: 200, body: { success: true } },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

  expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Acme" })).toBeNull();
  expect(api.requests).toEqual(["GET /api/me", "POST /api/auth/sign-out"]);
});

// fails if: a sign-out the API did not confirm shows the sign-in page as if the session had ended
it.each([
  {
    name: "an error from the API",
    reply: {
      status: 500,
      body: { type: "about:blank", title: "Internal server error", status: 500, code: "internal_error" },
    },
    message: "Could not sign out. Try again.",
  },
  { name: "the API down", reply: new TypeError("Failed to fetch"), message: "Could not reach the API." },
])("a sign-out that fails with $name keeps the home and says so", async ({ reply, message }) => {
  renderApp({ "/api/me": SIGNED_IN, "POST /api/auth/sign-out": reply });

  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.getByRole("heading", { name: "Acme" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
});

// fails if: a session that expires while the page is open leaves the person on a broken screen
it("a session that expired before creating the workspace leads back to the sign-in page", async () => {
  renderApp({ "/api/me": FIRST_ACCESS, "POST /api/workspaces": UNAUTHENTICATED });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
});

// fails if: the page keeps loading forever when the API does not answer
it("with the API down, says it could not reach it", async () => {
  renderApp({ "/api/me": new TypeError("Failed to fetch") });

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the API.");
});

// fails if: a response outside the contract is shown as if it were valid
it("a response outside the contract is treated as an error, not displayed", async () => {
  renderApp({ "/api/me": { status: 200, body: { user: { name: "not the contract" } } } });

  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("The API answered in an unexpected format.")).toBeVisible();
  expect(screen.queryByText("not the contract")).toBeNull();
});

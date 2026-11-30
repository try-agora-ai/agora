import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { wasRead, writes } from "@/testing/requests.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "./testing/render-app.tsx";

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const FIRST_ACCESS = { status: 200, body: { user: USER, workspace: null } };

// #180: Sign out lives in the profile menu at the foot of the sidebar.
const signOut = async () => {
  fireEvent.keyDown(screen.getByRole("button", { name: USER.name }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
};

const noCredentialFields = () => {
  expect(document.querySelectorAll('input[type="password"], input[type="email"]')).toHaveLength(0);
  expect(screen.queryByLabelText(/email|password/i)).toBeNull();
};

// fails if: a person without a session does not see the sign-in page with both providers, or is asked for a password
// (#127: the email field asks only where to send a sign-in link)
it("without a session shows the sign-in page with Google, Microsoft and an email link, and asks for no password", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  expect(await screen.findByRole("heading", { name: "Agora" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Email" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
});

// fails if: the buttons do not start the login with the provider, or lose the page the person was opening
it.each([
  { button: "Sign in with Google", provider: "google" },
  { button: "Sign in with Microsoft", provider: "microsoft" },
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
  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));
  expect(visited).toEqual(["/api/auth/sign-in/google?returnTo=%2F"]);
});

// fails if: a signed-in person does not land on Work in their workspace
it("with a session and a workspace shows Work with the workspace and the person", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS });

  expect(await screen.findByText("Acme")).toBeVisible();
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  expect(screen.getByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
  noCredentialFields();
});

// fails if: the first access does not offer to create the workspace, or creating it does not lead to its home
it("on the first access asks for the workspace name, creates it and shows its home", async () => {
  const { api } = renderApp({
    "/api/me": [FIRST_ACCESS, SIGNED_IN],
    "POST /api/workspaces": { status: 201, body: WORKSPACE },
    "/api/rooms": NO_ROOMS,
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "  Acme  " } });
  noCredentialFields();
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByText("Acme")).toBeVisible();
  expect(api.bodies).toEqual([{ name: "  Acme  " }]);
});

// fails if: a person without a sign-up invite gets the form to create a workspace, or cannot join the waitlist (#1074)
it("on the first access without a sign-up invite shows the waitlist instead of the form", async () => {
  const { api } = renderApp({
    "/api/me": {
      status: 200,
      body: { user: USER, workspace: null, signUp: { status: "signup_invite_required", waitlisted: false } },
    },
    "POST /api/me/waitlist": { status: 200, body: { alreadyWaiting: false } },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Join the waitlist" }));

  expect(
    await screen.findByText(`You're on the waitlist. We'll email ${USER.email} when your invite is ready.`),
  ).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Workspace name" })).toBeNull();
  expect(writes(api.requests)).toEqual(["POST /api/me/waitlist"]);
});

// fails if: a person a member invited gets the form to create a workspace of their own, or cannot join the one that
// invited them without its link (#1413)
it("on the first access of an invited person, offers to join the inviting workspace and lands in it", async () => {
  const invited = {
    status: 200,
    body: {
      user: USER,
      workspace: null,
      signUp: {
        status: "workspace_invite_pending",
        waitlisted: false,
        invitedTo: [{ workspaceId: WORKSPACE.id, workspaceName: "Acme" }],
      },
    },
  };
  const { api } = renderApp({
    "/api/me": [invited, SIGNED_IN],
    "POST /api/me/join": { status: 200, body: WORKSPACE },
    "/api/rooms": NO_ROOMS,
  });

  expect(await screen.findByRole("heading", { level: 2, name: "You've been invited" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Workspace name" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Join Acme" }));

  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  expect(api.bodies).toEqual([{ workspaceId: WORKSPACE.id }]);
});

// fails if: the daily limit of open sign-up is shown as a generic failure, so the person does not know to wait (#1413)
it("a creation past the daily limit shows the API's message", async () => {
  renderApp({
    "/api/me": FIRST_ACCESS,
    "POST /api/workspaces": {
      status: 429,
      body: {
        type: "about:blank",
        title: "Too many new workspaces from this network today",
        status: 429,
        code: "rate_limited",
        detail: "Try again tomorrow, or ask a teammate to invite you to their workspace.",
      },
    },
  });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Try again tomorrow");
});

// fails if: a blank name is sent to the API, or the person is not told what to fix
it("a blank workspace name is refused on the page with a clear message, without calling the API", async () => {
  const { api } = renderApp({ "/api/me": FIRST_ACCESS });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name for the workspace.");
  expect(writes(api.requests)).toEqual([]);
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
    "/api/rooms": NO_ROOMS,
    "POST /api/auth/sign-out": { status: 200, body: { success: true } },
  });
  // The button shows before Work's effect asks for the Rooms; on a slow runner the click would otherwise go first.
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  await signOut();

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(screen.queryByText("Acme")).toBeNull();
  expect(writes(api.requests)).toEqual(["POST /api/auth/sign-out"]);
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
  {
    name: "the API down",
    reply: new TypeError("Failed to fetch"),
    message: "Agora couldn't connect. Check your connection and try again.",
  },
])("a sign-out that fails with $name keeps the home and says so", async ({ reply, message }) => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "POST /api/auth/sign-out": reply });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();

  await signOut();

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.getByText("Acme")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Sign in with Google" })).toBeNull();
});

// fails if: a session that expires while the page is open leaves the person on a broken screen
it("a session that expired before creating the workspace leads back to the sign-in page", async () => {
  renderApp({ "/api/me": FIRST_ACCESS, "POST /api/workspaces": UNAUTHENTICATED });

  fireEvent.change(await screen.findByRole("textbox", { name: "Workspace name" }), { target: { value: "Acme" } });
  fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

  expect(await screen.findByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
});

// fails if: the page keeps loading forever when the API does not answer
it("with the API down, says it could not reach it", async () => {
  renderApp({ "/api/me": new TypeError("Failed to fetch") });

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Agora couldn't connect. Check your connection and try again.",
  );
});

// fails if: a screen outside Work waits for its chunk once the session is read, showing a skeleton or nothing, now that
// it is a chunk of its own out of the entry (#706)
it.each([
  ["signed out", UNAUTHENTICATED, "heading", "Welcome to Agora"],
  ["on the first access", FIRST_ACCESS, "button", "Create workspace"],
  ["with the API down", new TypeError("Failed to fetch"), "button", "Try again"],
] as const)("%s, the screen draws as the session is read, with no skeleton", async (_, reply, role, name) => {
  const session = Promise.withResolvers<{ status: number; body: unknown } | Error>();
  renderApp({ "/api/me": session.promise });

  await act(async () => session.resolve(reply));

  expect(screen.getByRole(role, { name })).toBeVisible();
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
});

// fails if: a screen outside Work drawn before its chunk is in fails, or never shows once it arrives (#706)
it("the page to sign in, drawn before its chunk is in, shows once it arrives", async () => {
  // A module graph of its own, so the chunk of the screens outside Work is not in yet: the other tests have it.
  vi.resetModules();
  const [{ default: App }, { createApiClient }, { fakeApiFetch }, { fakeRealtime }] = await Promise.all([
    import("./App.tsx"),
    import("./lib/api.ts"),
    import("./testing/fake-api.ts"),
    import("./testing/fake-event-source.ts"),
  ]);
  const api = fakeApiFetch({ "/api/me": UNAUTHENTICATED, "/api/auth/sign-in/people": { status: 404, body: {} } });
  render(
    <App
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      initialSession={Promise.resolve({ ok: false, failure: "unauthenticated" })}
      location={{ pathname: "/", search: "" }}
      navigate={() => undefined}
    />,
  );

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: a response outside the contract is shown as if it were valid
it("a response outside the contract is treated as an error, not displayed", async () => {
  renderApp({ "/api/me": { status: 200, body: { user: { name: "not the contract" } } } });

  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Agora received an unexpected response.")).toBeVisible();
  expect(screen.queryByText("not the contract")).toBeNull();
});

const PEOPLE = {
  status: 200,
  body: {
    people: [
      { id: USER.id, name: "Ana Lima", email: "ana@acme.test", workspaceName: "Acme" },
      {
        id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
        name: "Carla Dias",
        email: "carla@globex.test",
        workspaceName: "Globex",
      },
    ],
  },
};

// fails if: a development build does not offer the sample people, or signing in as one loses the page being opened
it("in development, Sign in as… lists the people and signs in as the one chosen", async () => {
  vi.stubEnv("DEV", true);
  vi.stubEnv("PROD", false);
  const { visited } = renderApp({ "/api/me": UNAUTHENTICATED, "/api/auth/people": PEOPLE }, "/rooms/42");

  const list = await screen.findByRole("region", { name: "Sign in as…" });
  expect(
    within(list)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Ana LimaAcme · ana@acme.test", "Carla DiasGlobex · carla@globex.test"]);
  fireEvent.click(within(list).getByRole("button", { name: /Carla Dias/ }));

  expect(visited).toEqual(["/api/auth/sign-in-as/user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9?returnTo=%2Frooms%2F42"]);
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

// fails if: Sign in as… shows up where the API does not offer it, as in production
it("Sign in as… does not appear when the API answers 404", async () => {
  vi.stubEnv("DEV", true);
  vi.stubEnv("PROD", false);
  renderApp(
    {
      "/api/me": UNAUTHENTICATED,
      "/api/auth/people": {
        status: 404,
        body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
      },
    },
    "/",
  );

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("region", { name: "Sign in as…" })).toBeNull());
});

// fails if: a production build asks the API for people to sign in as
it("a production build never asks for the people one can sign in as", async () => {
  // The build condition itself, as `vite build` sets it, and not a flag the test hands to the app.
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
  const { api } = renderApp({ "/api/me": UNAUTHENTICATED, "/api/auth/people": PEOPLE });

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(wasRead(api.requests, "/api/auth/people")).toBe(false);
  expect(screen.queryByRole("region", { name: "Sign in as…" })).toBeNull();
});

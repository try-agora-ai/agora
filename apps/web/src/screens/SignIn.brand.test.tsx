import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderApp, USER } from "@/testing/render-app.tsx";

const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};

// fails if: the sign-in page loses the brand scene or its welcome
it("the sign-in page shows the brand scene beside the welcome", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  expect(await screen.findByRole("heading", { level: 2, name: "Welcome to Agora" })).toBeVisible();
  expect(screen.getByText("Sign in to work with your team and its agents.")).toBeVisible();
  expect(screen.getByText("Great work. Shared intelligence.")).toBeVisible();
});

// fails if: the sign-in page shows the wordmark twice, which a screen reader reads as two pages
it("the sign-in page has one top heading, the wordmark", async () => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  await screen.findByRole("heading", { name: "Welcome to Agora" });
  expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Agora"]);
});

// fails if: a provider button loses its brand's mark, the mark is read aloud on top of the label, or the label leaves
// the wording the brand allows
it.each([
  { label: "Sign in with Google", logo: "google" },
  { label: "Sign in with Microsoft", logo: "microsoft" },
])("$label shows the brand's mark beside its label", async ({ label, logo }) => {
  renderApp({ "/api/me": UNAUTHENTICATED });

  const button = await screen.findByRole("button", { name: label });
  expect(button).toHaveTextContent(label);
  const marks = button.querySelectorAll("svg");
  expect(marks).toHaveLength(1);
  expect(marks[0]).toHaveAttribute("data-logo", logo);
  expect(marks[0]).toHaveAttribute("aria-hidden", "true");
});

// fails if: the invite page loses the brand scene
it("the invite page shows the brand scene beside who invited to which workspace", async () => {
  renderApp(
    {
      "/api/me": { status: 200, body: { user: USER, workspace: null } },
      "POST /api/invites/preview": {
        status: 200,
        body: { workspaceName: "Acme", inviterName: "Ana Souza", nameRequired: false },
      },
    },
    "/invite#token=tok_123",
  );

  expect(await screen.findByRole("heading", { level: 2, name: "Acme" })).toBeVisible();
  expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Agora"]);
  expect(screen.getByText("Great work. Shared intelligence.")).toBeVisible();
});

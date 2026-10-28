import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderApp, USER } from "@/testing/render-app.tsx";
import { applyAppStyles } from "@/testing/styles.ts";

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

// fails if: a provider button stops drawing the brand's own published button, or the label a screen reader reads
// leaves the wording the brand allows, or the screen-reader label duplicates the label already drawn in the asset
it.each([
  { label: "Sign in with Google", asset: /\/google-signin-light-square\.svg\b/ },
  { label: "Sign in with Microsoft", asset: /\/ms-symbollockup_signin_light\.svg\b/ },
])("$label draws the brand's own button and is named by its label", async ({ label, asset }) => {
  applyAppStyles();
  renderApp({ "/api/me": UNAUTHENTICATED });

  const button = await screen.findByRole("button", { name: label });
  // The asset already draws the label: hidden from assistive technology, so the brand is not read twice.
  const images = button.querySelectorAll("img");
  expect(images).toHaveLength(1);
  expect(images[0]).toHaveAttribute("src", expect.stringMatching(asset));
  expect(images[0]).toHaveAttribute("aria-hidden", "true");
  expect(button).toHaveAccessibleName(label);
  expect(getComputedStyle(within(button).getByText(label))).toMatchObject({
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
  });
  // That the asset is the brand's file, unedited and at its own size, is checked where it loads: e2e/sign-in-page.spec.ts.
});

// fails if: the invite page loses the brand scene
it("the invite page shows the brand scene beside who invited to which workspace", async () => {
  renderApp(
    {
      "/api/me": { status: 200, body: { user: USER, workspace: null } },
      "POST /api/invites/preview": { status: 200, body: { workspaceName: "Acme", inviterName: "Ana Souza" } },
    },
    "/invite#token=tok_123",
  );

  expect(await screen.findByRole("heading", { level: 2, name: "Acme" })).toBeVisible();
  expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Agora"]);
  expect(screen.getByText("Great work. Shared intelligence.")).toBeVisible();
});

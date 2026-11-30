import { expect, type Page } from "@playwright/test";
import { api, bodyOf, test } from "./support/collaboration.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #1413 (ADR-0173): open sign-up in a real browser, on the stack that runs with SIGN_UP=open. The newcomers come from
// the sign-up demo data: they signed in once and belong to no workspace.

/** The newcomer signs in by the development sign-in, which lands on their first access, not on Work. */
async function newcomer(page: Page, name: string) {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
}

// fails if: a newcomer without an invite cannot create their own workspace, or it does not start on the Trial
test("a newcomer without an invite creates their own workspace, on the Trial", async ({ page }) => {
  await newcomer(page, "Nora Novak");

  await expect(page.getByRole("heading", { level: 2, name: "Create workspace" })).toBeVisible();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Novak Studio");
  await page.getByRole("button", { name: "Create workspace" }).click();

  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  const me = await page.evaluate(async () => (await fetch("/api/me")).json());
  expect(me.workspace).toMatchObject({ name: "Novak Studio", role: "owner" });
  // ADR-0121: a new workspace opens on its first-run dialog, which covers the sidebar until closed.
  const wizard = page.getByRole("dialog", { name: "Welcome to Agora" });
  await wizard.getByRole("button", { name: "Close", exact: true }).click();
  await expect(wizard).toBeHidden();
  await openSidebarPage(page, "Manage", "Billing");
  await expect(page.getByRole("region", { name: "Plan", exact: true })).toContainText("Trial");
});

// fails if: a person a member invited is offered to create a workspace of their own, or cannot join the inviting one
// without the invite's link
test("an invited person joins the workspace that invited them, without the link", async ({ page, signIn }) => {
  const helena = await signIn("Helena Prado");
  await bodyOf(await api(helena, "POST", "/invites", { email: "otto@newcomer.test" }), 201);

  await newcomer(page, "Otto Ortiz");

  await expect(page.getByRole("heading", { level: 2, name: "You've been invited" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Workspace name" })).toHaveCount(0);
  await page.getByRole("button", { name: "Join Northwind" }).click();

  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  const me = await page.evaluate(async () => (await fetch("/api/me")).json());
  expect(me.workspace).toMatchObject({ name: "Northwind", role: "member" });
  await expect(page.getByRole("list", { name: "Rooms" })).toContainText("General");
});

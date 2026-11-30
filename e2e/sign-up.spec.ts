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

// fails if: a newcomer without an invite cannot create their own workspace, it does not start on the Trial, its first
// run is not a page of its own that resumes after a reload, a step cannot be skipped, or its end does not open General
// (#1412, ADR-0172)
test("a newcomer creates their own workspace and skips every step of the first run, landing in General", async ({
  page,
}) => {
  await newcomer(page, "Nora Novak");

  await expect(page.getByRole("heading", { level: 2, name: "Create workspace" })).toBeVisible();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Novak Studio");
  await page.getByRole("button", { name: "Create workspace" }).click();

  const workspaceStep = page.getByRole("form", { name: "Your workspace" });
  await expect(workspaceStep).toBeVisible();
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toHaveCount(0);
  const me = await page.evaluate(async () => (await fetch("/api/me")).json());
  expect(me.workspace).toMatchObject({ name: "Novak Studio", role: "owner" });
  await workspaceStep.getByRole("button", { name: "Skip" }).click();

  // The step is the server's: a reload resumes where the Owner left.
  await expect(page.getByRole("form", { name: "Your team" })).toBeVisible();
  await page.reload();
  const team = page.getByRole("form", { name: "Your team" });
  await expect(team).toBeVisible();
  await team.getByRole("button", { name: "Start from scratch" }).click();
  await page.getByRole("form", { name: "What your agents know" }).getByRole("button", { name: "Skip" }).click();
  await page.getByRole("form", { name: "Invite your teammates" }).getByRole("button", { name: "Skip" }).click();
  const plan = page.getByRole("form", { name: "Choose how to continue" });
  await expect(plan.getByRole("region", { name: "Trial" })).toBeVisible();
  await plan.getByRole("button", { name: "Continue on Trial" }).click();

  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  await expect(page).toHaveURL(/\/rooms\/room_/);
  await expect(page.getByRole("heading", { level: 1, name: "General" })).toBeVisible();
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
  // #1412: the first run is the Owner's of a new workspace; a person who joins never sees it.
  await expect(page.getByRole("form", { name: "Your workspace" })).toHaveCount(0);
});

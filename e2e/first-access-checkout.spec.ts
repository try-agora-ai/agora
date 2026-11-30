import { expect, type Page, test } from "@playwright/test";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #1412 (ADR-0172): the plan step at the end of the first run, against the fake Stripe of the stack. The newcomer
// comes from the sign-up demo data: they signed in once and belong to no workspace.

/** Skips the first run up to its plan step. */
async function upToThePlan(page: Page) {
  await page.getByRole("form", { name: "Your workspace" }).getByRole("button", { name: "Skip" }).click();
  await page.getByRole("form", { name: "Your team" }).getByRole("button", { name: "Start from scratch" }).click();
  await page.getByRole("form", { name: "What your agents know" }).getByRole("button", { name: "Skip" }).click();
  await page.getByRole("form", { name: "Invite your teammates" }).getByRole("button", { name: "Skip" }).click();
}

// fails if: choosing a plan does not reach the provider's checkout, a cancel does not come back to the plan step on the
// Trial, a return is told as a confirmed payment before the webhook, or the webhook's plan is not shown before the
// first run ends in General
test("a newcomer cancels a checkout, then pays, and the plan shows once the provider confirms it", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Paula Pires/ }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Pires Design");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await upToThePlan(page);
  const plan = page.getByRole("form", { name: "Choose how to continue" });
  await expect(plan.getByRole("region", { name: "Trial" })).toBeVisible();

  await plan.getByRole("button", { name: "Choose Growth" }).click();
  await expect(page.getByRole("heading", { name: "Fake Stripe checkout" })).toBeVisible();
  await page.getByRole("link", { name: "Cancel" }).click();

  await expect(page.getByText("Checkout canceled. You're still on the Trial.")).toBeVisible();
  await expect(page).toHaveURL(`${stackInfo().webUrl}/`);
  await page.getByRole("button", { name: "Choose Growth" }).click();
  await page.getByRole("link", { name: "Pay" }).click();

  await expect(page.getByText(/Waiting for the payment provider to confirm the payment/)).toBeVisible();
  await expect(page.getByText(/Payment confirmed/)).toHaveCount(0);
  const delivered = await (await fetch(stackInfo().paymentsControlUrl, { method: "POST" })).json();
  expect(delivered).toEqual({ statuses: [200] });
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText("Payment confirmed. You're on Growth.")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(page.getByRole("heading", { level: 1, name: "General" })).toBeVisible();
  await openSidebarPage(page, "Manage", "Billing");
  await expect(page.getByRole("region", { name: "Plan", exact: true })).toContainText("Growth");
});

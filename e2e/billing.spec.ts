import { expect, test } from "@playwright/test";
import { startService } from "./support/processes.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

/** Runs the operator's plan command against this stack's API database, as `bun run ops:plan` does. */
async function setPlan(workspaceId: string, plan: string) {
  const command = startService(
    "ops:plan",
    "apps/api/",
    ["src/plan.ts", "set", workspaceId, plan, "--by", "e2e"],
    stackInfo().apiEnv,
  );
  const code = await new Promise<number | null>((resolve) => command.process.once("exit", resolve));
  if (code !== 0) throw new Error(`ops:plan failed:\n${command.output()}`);
}

// fails if: an Owner cannot reach Manage → Billing, or it does not show the plan the operator set with its credits;
// or Usage is not in credits (#1340)
test("an Owner opens Billing and sees the plan's credits, then Usage in credits", async ({ page }) => {
  await page.goto(stackInfo().webUrl);
  await page.getByRole("button", { name: /^Ana Lima Acme/ }).click();
  const me = await page.evaluate(async () => (await fetch("/api/me")).json());
  const workspaceId: string = me.workspace.id;
  // ADR-0149: the operator sets the plan; with BILLING_ENFORCEMENT off (the stack's default) nothing is refused.
  await setPlan(workspaceId, "starter");

  await openSidebarPage(page, "Manage", "Billing");

  await expect(page.getByRole("heading", { level: 1, name: "Billing", exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/manage/billing");
  await expect(page.getByRole("region", { name: "Plan", exact: true })).toContainText("Starter");
  await expect(page.getByRole("region", { name: "Credits available", exact: true })).toContainText("10,000");
  await expect(page.getByRole("list", { name: "Credit grants", exact: true })).toContainText("Plan credits");
  await expect(page.getByRole("region", { name: "Storage", exact: true })).toContainText("of 10 GB");

  await openSidebarPage(page, "Manage", "Usage");

  await expect(page.getByRole("heading", { level: 1, name: "Usage", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Credits used", exact: true })).toBeVisible();
});

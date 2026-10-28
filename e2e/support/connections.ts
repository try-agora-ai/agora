import { expect, type Page } from "@playwright/test";

/** The roots or the failed reading the person can recover, followed by the same explicit choice in either case. */
export async function chooseSourceRoot(page: Page, source: "Notion" | "Google Drive", root: string) {
  const choose = page.getByRole("dialog", { name: `Choose what to sync from ${source}` });
  const checkbox = choose.getByRole("checkbox", { name: root, exact: true });
  const list = page.getByRole("heading", { level: 1, name: "Connections", exact: true }).locator("..").locator("..");
  const retry = choose
    .getByRole("alert")
    .getByRole("button", { name: "Try again" })
    .or(list.getByRole("alert").getByRole("button", { name: "Try again" }));

  // A failed read is a supported outcome: waiting only for the checkbox leaves the journey stuck on that error.
  await checkbox.or(retry).first().waitFor({ state: "visible" });
  if (await retry.isVisible()) {
    await expect(retry).toBeEnabled();
    await retry.click();
  }
  await expect(checkbox).toBeVisible();
  await checkbox.locator("..").click();
  await expect(checkbox).toBeChecked();
  await choose.getByRole("button", { name: "Start syncing" }).click();
  await expect(choose).toHaveCount(0);
}

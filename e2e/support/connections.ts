import { expect, type Page } from "@playwright/test";
import { attachRootReadFailure } from "./root-diagnostics.ts";

/** Requires the source's tree before making the same explicit choice as the person. */
export async function chooseSourceRoot(page: Page, source: "Notion" | "Google Drive", root: string) {
  const choose = page.getByRole("dialog", { name: `Choose what to sync from ${source}` });
  const checkbox = choose.getByRole("checkbox", { name: root, exact: true });

  // A visible error must fail the journey: retrying here also hides internal errors from the API.
  try {
    await expect(checkbox).toBeVisible();
  } catch (error) {
    await attachRootReadFailure(page.context());
    throw error;
  }
  await checkbox.locator("..").click();
  await expect(checkbox).toBeChecked();
  await choose.getByRole("button", { name: "Start syncing" }).click();
  await expect(choose).toHaveCount(0);
  // #739: the end of the choice offers a Collection of it; the journey makes its Collection from Library instead.
  const end = page.getByRole("dialog", { name: `Syncing from ${source}` });
  await end.getByRole("button", { name: "Not now" }).click();
  await expect(end).toHaveCount(0);
}

/** An abandoned browser request can still fail inside the API; a later tree must not hide that server error. */
export function assertRootReadLogs(log: string): void {
  const failed = log
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter((line) => line.path === "/library/connections/:connectionId/roots" && line.status >= 500)
    .map(({ requestId, status }) => ({ requestId, status }));
  expect(failed, "Roots readings must not hide internal errors behind a later successful reading").toEqual([]);
}

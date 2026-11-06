import { expect, type Page, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// #495: the journey written by the QA of the collaboration (2026-10-26), on the real stack. Igor, of the demo data,
// opens a Room of his own with Julia in it, so no other journey's draft or messages are in the way.

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const composer = (page: Page) => page.getByLabel("Message", { exact: true });
const mentionList = (page: Page) => page.getByRole("listbox", { name: "Mention" });

async function roomWithJulia(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^Igor Santos/ }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  await page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
  const dialog = page.getByRole("dialog", { name: "New room" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(`Mention picker ${crypto.randomUUID().slice(0, 8)}`);
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(conversation(page)).toBeVisible();
  await conversation(page).getByRole("button", { name: "Add people" }).click();
  const people = page.getByRole("region", { name: /^Add people to / });
  await people.getByText("julia@northwind.test").click();
  await people.getByRole("button", { name: "Add 1 member" }).click();
  await expect(people).not.toBeVisible();
}

// fails if: Escape permanently suppresses a new mention at the same caret position after the old draft was deleted.
test("the mention picker opens for a new at sign after Escape and deleting the old draft", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  try {
    const page = await context.newPage();
    await roomWithJulia(page);
    const box = composer(page);
    await box.pressSequentially("@");
    await expect(mentionList(page)).toBeVisible();
    await box.press("Escape");
    await expect(mentionList(page)).toHaveCount(0);
    await box.press("Control+a");
    await box.press("Backspace");
    await expect(box).toHaveValue("");
    await box.pressSequentially("@Jul");
    await expect(mentionList(page)).toBeVisible();
    await box.press("Enter");
    await expect(box).toHaveValue(/^@Julia Reis\s*$/);
    await expect(conversation(page).getByTestId("message-text")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #496: the QA of the collaboration (2026-10-26, finding 2), on the real stack. A read is the person's, not the
// tab's: two tabs of Julia, one following another Room, and the mention read in the other. The people come from the
// demo data (`bun run demo:seed`).

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const composer = (page: Page) => page.getByLabel("Message", { exact: true });

async function signIn(browser: Browser, name: string, contexts: BrowserContext[]): Promise<Page> {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return page;
}

// fails if: a mention already read in one tab stays falsely unread in another tab even after that tab regains focus.
test("reading a mention in one tab clears the other tab's marker when it regains focus", async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  try {
    const [igor, julia] = await Promise.all([
      signIn(browser, "Igor Santos", contexts),
      signIn(browser, "Julia Reis", contexts),
    ]);
    await igor.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
    const dialog = igor.getByRole("dialog", { name: "New room" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(`QA read marker ${crypto.randomUUID().slice(0, 8)}`);
    await dialog.getByRole("button", { name: "Create room" }).click();
    await expect(conversation(igor)).toBeVisible();
    const path = new URL(igor.url()).pathname;
    await conversation(igor).getByRole("button", { name: "Add people" }).click();
    const people = igor.getByRole("region", { name: /^Add people to / });
    await people.getByText("julia@northwind.test").click();
    await people.getByRole("button", { name: "Add 1 member" }).click();
    await expect(people).not.toBeVisible();
    await julia.goto(path);
    await expect(composer(julia)).toBeVisible();

    await openSidebarPage(julia, "Work", "Sales desk");
    await expect(julia.getByRole("heading", { level: 1, name: "Sales desk", exact: true })).toBeVisible();
    const secondTab = await julia.context().newPage();
    await secondTab.goto(new URL(julia.url()).pathname);
    await expect(composer(secondTab)).toBeVisible();
    await composer(igor).pressSequentially("@Julia Reis QA shared read marker");
    await composer(igor).press("Enter");
    const target = (page: Page) => page.getByRole("list", { name: "Rooms" }).locator(`a[href="${path}"]`);
    await expect(target(julia).getByRole("img", { name: "Mentioned", exact: true })).toBeVisible();
    await expect(target(secondTab).getByRole("img", { name: "Mentioned", exact: true })).toBeVisible();
    await secondTab.bringToFront();
    await openSidebarPage(secondTab, "Work", { href: path });
    await expect(conversation(secondTab).locator('article[data-mentions-you="true"]')).toHaveCount(1);
    await expect(target(secondTab).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const response = await julia.context().request.get("/api/rooms");
        const body = await response.json();
        return body.rooms.find((entry: { id: string }) => path.endsWith(entry.id))?.mentioned;
      })
      .toBe(false);
    await julia.bringToFront();
    await expect(target(julia).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

import { type APIResponse, type BrowserContext, expect, type Locator, type Page } from "@playwright/test";
import { chooseSourceRoot } from "./connections.ts";
import { test as base, watchSourceRoots } from "./source-diagnostics.ts";
import { stackInfo } from "./stack.ts";

// What the collaboration journeys (room-colaboracao-*.spec.ts, from the QA of 2026-10-26) share: people signed in from
// browsers of their own, the Room's conversation, and the requests a person's own session makes to the API to set a
// journey up. Nothing here prints what a message says (ADR-0014).

/** One person: a browser context of their own, which no other person shares, and its first page. */
export type Person = { context: BrowserContext; page: Page };

/** Signs a person in; `prepare` runs on their context before the first page opens. */
type SignIn = (name: string, prepare?: (context: BrowserContext) => Promise<unknown>) => Promise<Person>;

/** Playwright's `test`, with `signIn`: every context it opens is closed after the test, whatever its end. */
export const test = base.extend<{ signIn: SignIn }>({
  signIn: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (name, prepare) => {
      const context = await browser.newContext({ baseURL: stackInfo().webUrl });
      contexts.push(context);
      await watchSourceRoots(context);
      await prepare?.(context);
      const page = await context.newPage();
      await page.goto("/");
      await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
      return { context, page };
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

export const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
/** The faces of who else has the Room open, the button that opens Room settings at People (#635). */
export const online = (page: Page) => page.getByRole("button", { name: /^View members:/ });
/** One face among them, by the name in its title. */
export const onlineFace = (page: Page, name: string) => online(page).locator(`[title="${name}"]`);

/** The texts of the conversation's messages, people's and agents' alike. */
export const messages = (page: Page) => conversation(page).getByTestId("message-text");

/** The native Message textbox, by its accessible name (#466). */
export const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

/** Sends `text` from the composer and waits for the composer to empty and the message to show once. */
export async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(composer(page)).toHaveValue("");
  await expect(messages(page).filter({ hasText: text })).toHaveCount(1);
}

/** The card a citation opens on hover or focus, with the passage the agent read. */
export const citationCard = (page: Page) => page.locator('[data-slot="hover-card-content"]');

/**
 * Opens the origin of a citation as a person does: the pointer rests on the number until its card opens, then clicks.
 * A click that brings the pointer and the focus at once starts two open timers in the card (Radix HoverCard does not
 * clear the first), and leaving cancels only the second: the first opens the card after the pointer has gone.
 */
export async function openCitation(page: Page, citation: Locator) {
  await citation.hover();
  await expect(citationCard(page)).toBeVisible();
  const popup = page.waitForEvent("popup");
  await citation.click();
  return popup;
}

/**
 * Takes the pointer and the focus off a citation and waits for its card to close. The card closes a moment after both
 * leave, and fades out: until it is gone, it covers whatever the next step clicks.
 */
export async function leaveCitation(page: Page) {
  await page.mouse.move(0, 0);
  await composer(page).focus();
  await expect(citationCard(page)).toHaveCount(0);
}

/** Creates a Room through the sidebar's "New Room" and returns its address. */
export async function createRoom(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
  const dialog = page.getByRole("dialog", { name: "New room" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

/**
 * A request of the person's own session to the API, at `/api` + `path`: what a journey uses to set itself up faster
 * than the screens would, or to prove what the screens hide. A write carries the web's origin, as the browser's does.
 */
export function api(person: Person, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, data?: unknown) {
  return person.context.request.fetch(`/api${path}`, {
    method,
    headers: { origin: stackInfo().webUrl },
    ...(data === undefined ? {} : { data }),
  });
}

/** The body of `response`, once its status is `status`; only the fields a journey reads are typed. */
export async function bodyOf<T>(response: APIResponse, status: number): Promise<T> {
  expect(response.status()).toBe(status);
  // Annotated, as the other journeys read a body: the journey's own assertions are what check its fields.
  return response.json();
}

/** A hold on a reply of the fake model: it answers once the test opens it. */
export function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: () => resolve() };
}

/** Ticks a checkbox as a person does: its input is visually hidden, and what they click is what holds it. */
export async function tick(checkbox: Locator) {
  await checkbox.locator("..").click();
  await expect(checkbox).toBeChecked();
}

/**
 * Leaves `source` connected through its fake OAuth and synced from `root`, then waits for its documents. The stack is
 * one for the whole run: an earlier journey may have connected it already, and then only the wait is left.
 */
export async function syncedSource(page: Page, source: "Notion" | "Google Drive", root: string) {
  await page.goto("/library/connections");
  // #426: the list shows only the Connections there are, and Files always: once Files shows, the list was read.
  await expect(page.getByRole("listitem", { name: "Files", exact: true })).toBeVisible();
  if ((await page.getByRole("listitem", { name: source, exact: true }).count()) === 0) {
    await page.getByRole("button", { name: "Add Connection" }).click();
    await page
      .getByRole("dialog", { name: "Add connections" })
      .getByRole("listitem", { name: source })
      .getByRole("button")
      .click();
    await page
      .getByRole("dialog", { name: `Connect ${source}` })
      .getByRole("button", { name: `Continue to ${source === "Notion" ? "Notion" : "Google"}` })
      .click();
    await chooseSourceRoot(page, source, root);
  }
  // The page follows a sync only while it runs: opened again, it reads the count from the server.
  await expect
    .poll(
      async () => {
        await page.goto("/library/connections");
        const synced = page.getByRole("listitem", { name: source, exact: true });
        await expect(synced).toContainText("documents");
        return (await synced.innerText()).replace(/\s+/g, " ");
      },
      { timeout: 60_000 },
    )
    .toMatch(/Synced \d+ documents/);
}

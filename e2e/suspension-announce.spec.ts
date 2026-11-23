import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { AgentResponse, CollectionResponse, MeResponse } from "../packages/contracts/src/index.ts";
import { composer } from "./support/collaboration.ts";
import { expectRoomMark } from "./support/room-marks.ts";
import { stackInfo } from "./support/stack.ts";

// The journey of the access QA (2026-10-26, finding 3), with the helpers it needs (#497).

type Person = { context: BrowserContext; page: Page };
const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

async function signedIn(browser: Browser, name: string): Promise<Person> {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return { context, page };
}

async function createRoom(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
  const dialog = page.getByRole("dialog", { name: "New room" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function addPerson(page: Page, email: string) {
  const panel = page.getByRole("complementary", { name: "Room details" });
  if (!(await panel.isVisible())) await page.getByTitle("Open Room details", { exact: true }).click();
  await panel.getByRole("button", { name: "Add people" }).click();
  const step = page.getByRole("region", { name: /^Add people to / });
  await step.getByText(email, { exact: true }).click();
  await step.getByRole("button", { name: "Add 1 member" }).click();
  await expect(step).toHaveCount(0);
}

async function request(person: Person, method: "GET" | "POST" | "DELETE", path: string, data?: unknown) {
  return person.context.request.fetch(`${stackInfo().webUrl}/api${path}`, {
    method,
    headers: { origin: new URL(stackInfo().webUrl).origin },
    ...(data === undefined ? {} : { data }),
  });
}

async function userId(person: Person): Promise<string> {
  return MeResponse.parse(await (await request(person, "GET", "/me")).json()).user.id;
}

declare global {
  interface Window {
    /** How many `ready` events the page's Room streams received: only a count, never the Room's contents. */
    suspensionAnnounceReady: number;
  }
}

/** Counts the `ready` of every stream, so the grant is revoked only once the Room is listening. */
async function countReady(person: Person) {
  await person.context.addInitScript(() => {
    window.suspensionAnnounceReady = 0;
    const NativeSource = window.EventSource;
    window.EventSource = class extends NativeSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        super.addEventListener("ready", () => {
          window.suspensionAnnounceReady++;
        });
      }
    };
  });
}

// fails if: the composer leaves for a suspension without a live announcement or focus in the screen that replaces it.
test("suspension announces the loss of access to assistive technology", async ({ browser }) => {
  const owner = await signedIn(browser, "Helena Prado");
  const admin = await signedIn(browser, "Igor Santos");
  const member = await signedIn(browser, "Julia Reis");
  const adminId = await userId(admin);
  const memberId = await userId(member);
  const created = await request(owner, "POST", "/collections", {
    name: "QA access announcement requirement",
    items: [],
  });
  expect(created.status()).toBe(201);
  const collection = CollectionResponse.parse(await created.json());
  for (const id of [adminId, memberId]) {
    const given = await owner.context.request.put(
      `${stackInfo().webUrl}/api/collections/${collection.id}/grants/${id}`,
      { headers: { origin: stackInfo().webUrl } },
    );
    expect(given.status()).toBe(204);
  }
  const path = await createRoom(admin.page, "QA access announced suspension");
  await addPerson(admin.page, "julia@northwind.test");
  // #758 (ADR-0082): the Room requires the Collection once an agent that knows it is in it.
  const keeper = await request(owner, "POST", "/agents", {
    name: `QA keeper ${crypto.randomUUID().slice(0, 8)}`,
    description: "",
    instructions: "Answer in one sentence.",
    model: "gpt-6-luna",
    collectionIds: [collection.id],
  });
  expect(keeper.status()).toBe(201);
  const linked = await request(admin, "POST", `${path}/agents`, {
    agentId: AgentResponse.parse(await keeper.json()).id,
    eventId: crypto.randomUUID(),
  });
  expect(linked.status()).toBe(201);
  await countReady(member);
  await member.page.goto(path);
  await expect.poll(() => member.page.evaluate(() => window.suspensionAnnounceReady)).toBeGreaterThan(0);
  await expect(composer(member.page)).toBeFocused();
  expect((await request(owner, "DELETE", `/collections/${collection.id}/grants/${memberId}`)).status()).toBe(204);
  await expect(member.page.getByRole("heading", { name: "No access", exact: true })).toBeVisible();
  await expectRoomMark(
    member.page.getByRole("list", { name: "Rooms" }).locator(`a[href="${path}"]`),
    "No access",
    "rgb(95, 104, 97)",
    "suspended-sidebar.png",
  );
  const notice = member.page.getByText("Your access to QA access announced suspension changed while you had it open.", {
    exact: true,
  });
  await expect(notice).toBeVisible();
  await expect
    .poll(
      () =>
        notice.evaluate((element) => {
          const live = element.closest(
            '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]',
          );
          const focused = document.activeElement;
          const main = element.closest("main");
          return live !== null || (focused !== null && focused !== document.body && main?.contains(focused) === true);
        }),
      { message: "The access change needs a live announcement or focus in its replacement screen" },
    )
    .toBe(true);
  // #497: both, without any of the Room's conversation in the announcement.
  await expect(member.page.getByRole("heading", { level: 2, name: "No access", exact: true })).toBeFocused();
  await expect(member.page.getByRole("status")).toContainText([
    "You no longer have access to QA access announced suspension.",
  ]);
});

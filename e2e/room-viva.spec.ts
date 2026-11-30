import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { forgetAllKnowledge } from "./support/agent-knowledge.ts";
import { composer } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #23: the walkthrough of the epic "Room viva", the seven steps of docs/DEVELOPMENT.md, on the real stack: two people in two
// browser contexts, the real run worker restarted in the middle of a reply, and a fake model provider whose replies
// the test holds and releases. The people come from the demo data (`bun run demo:seed`).

const ROOM = "Launch day";
const SUMMARY = "Summary: Julia has the release notes ready by Thursday, and you ship on Friday morning.";
const NEXT_STEPS = "Next steps: freeze the scope today, warn support on Thursday, ship on Friday.";

/** One release of a held reply: the fake answers when the test says so. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: () => resolve() };
}

const model = new FakeModel();
let modelUrl = "";
let worker: Service | undefined;

test.beforeAll(async ({ browser }) => {
  modelUrl = await model.start();
  worker = await startRunWorker(modelUrl);
  // #1446: Atlas as the demo data writes it, knowing nothing. The journeys before this one on the same stack (the
  // permissions demo) leave it knowing a Collection Igor does not read, and an agent whose knowledge a person does not
  // read is hidden from them (#945).
  const owner = await signedIn(browser, "Helena Prado");
  await forgetAllKnowledge(owner.page, "Atlas");
  await owner.context.close();
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await model.stop();
});

/** A browser of its own for the person, signed in through the sign-in page's "Sign in as…". */
async function signedIn(browser: Browser, name: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return { context, page };
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

/**
 * The text of every message in the conversation, people's and agents' alike, in the order the page shows them, as
 * it reads: #482, a mention of an agent is the name alone, without a badge.
 */
const messagesOf = async (page: Page) =>
  (await conversation(page).getByTestId("message-text").allInnerTexts()).map((text) => text.replace(/\s+/g, " "));

/** The text of the agents' messages only. */
const agentMessagesOf = (page: Page) =>
  conversation(page).locator('[data-actor="agent"]').getByTestId("message-text").allInnerTexts();

async function send(page: Page, text: string) {
  const box = composer(page);
  await box.fill(text);
  await box.press("Enter");
  await expect(conversation(page).getByTestId("message-text").filter({ hasText: text })).toHaveCount(1);
}

/** Writes "@Atlas" through the mention list, as a person does, then the rest, and sends it. */
async function mentionAtlas(page: Page, request: string) {
  const box = composer(page);
  await box.pressSequentially("@Atl");
  await page
    .getByRole("listbox", { name: "Mention" })
    .getByRole("option", { name: /^Atlas/ })
    .click();
  await box.pressSequentially(` ${request}`);
  await box.press("Enter");
  await expect(conversation(page).getByTestId("message-text").filter({ hasText: request })).toHaveCount(1);
}

test("the seven steps of the demo", async ({ browser }) => {
  let roomPath = "";
  // fails if: two people of one workspace cannot be in it at the same time from two browsers
  const people = await test.step("1. two people enter the same workspace in different browsers", async () => {
    const igor = await signedIn(browser, "Igor Santos");
    const julia = await signedIn(browser, "Julia Reis");
    await expect(igor.page.getByRole("navigation", { name: "Sidebar" })).toContainText("Northwind");
    await expect(julia.page.getByRole("navigation", { name: "Sidebar" })).toContainText("Northwind");
    return { igor, julia };
  });
  const { igor } = people;
  let { julia } = people;

  // fails if: the Room, the person or the agent added does not reach the other person
  await test.step("2. one creates a Room and adds the other and an agent", async () => {
    const { page } = igor;
    await page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }).click();
    await page.getByRole("dialog", { name: "New room" }).getByRole("textbox", { name: "Name" }).fill(ROOM);
    await page.getByRole("dialog", { name: "New room" }).getByRole("button", { name: "Create room" }).click();
    await expect(page.getByRole("heading", { level: 1, name: ROOM })).toBeVisible();
    roomPath = new URL(page.url()).pathname;

    await conversation(page).getByRole("button", { name: "Add people" }).click();
    const people = page.getByRole("region", { name: /^Add people to / });
    // The checkbox is visually hidden; a person clicks the row with the name.
    await people.getByText("julia@northwind.test").click();
    await people.getByRole("button", { name: "Add 1 member" }).click();
    await conversation(page).getByRole("button", { name: "Add agent" }).click();
    const agents = page.getByRole("region", { name: /^Add agents to / });
    await agents.getByText("Summarizes what the Room agreed on.").click();
    await agents.getByRole("button", { name: "Add 1 agent" }).click();
    await expect(conversation(page).getByText("Igor Santos added Atlas")).toBeVisible();

    // The list of Rooms is read again when the window gets the focus, or every 30 s (#11): Julia comes back to hers.
    await julia.page.bringToFront();
    await julia.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(julia.page.getByRole("list", { name: "Rooms" }).getByRole("link", { name: ROOM })).toBeVisible();
    await openSidebarPage(julia.page, "Work", ROOM);
    await expect(conversation(julia.page).getByText("Igor Santos added Julia Reis")).toBeVisible();
    await expect(conversation(julia.page).getByText("Igor Santos added Atlas")).toBeVisible();
  });

  // fails if: a message reaches the other person late, out of order, or without "is typing" while it is written
  await test.step("3. both exchange messages and see them in the same order, with who is typing", async () => {
    // #1343: the lines the turn's judge is asked about, by their text: the worker may still judge another Room's line.
    const judged: string[] = [];
    model.willJudge(({ lines }) => {
      judged.push(lines.at(-1)?.text ?? "");
      return { agents: [], reason: "between_people" };
    });
    await composer(igor.page).pressSequentially("We ship on Friday");
    await expect(julia.page.getByRole("status", { name: "Typing" })).toContainText("Igor Santos");
    await composer(igor.page).press("Enter");
    await send(julia.page, "Release notes by Thursday");
    await send(igor.page, "And support hears about it on Thursday afternoon");

    const expected = [
      "We ship on Friday",
      "Release notes by Thursday",
      "And support hears about it on Thursday afternoon",
    ];
    await expect.poll(() => messagesOf(igor.page)).toEqual(expected);
    await expect.poll(() => messagesOf(julia.page)).toEqual(expected);
    // #1328: no line names Atlas, so the turn asked the judge of each, which kept them between the people (#1343).
    await expect.poll(() => expected.filter((line) => judged.includes(line))).toEqual(expected);
    expect(model.received).toBe(0);
    expect(await agentMessagesOf(igor.page)).toEqual([]);
  });

  // fails if: the agent's reply shows up in pieces, while it is still being written, or not at all
  // fails if: the line does not say the agent is thinking before the model's first token, then writing (#522)
  await test.step("4. a mention of @Atlas shows it thinking, then writing, then its whole reply at once", async () => {
    const token = gate();
    const reply = gate();
    const streamed = model.streamed;
    model.willAnswer({
      kind: "reply",
      text: SUMMARY,
      tokenAfter: token.opened,
      streamBeforeHold: true,
      after: reply.opened,
    });

    await mentionAtlas(igor.page, "resuma o que combinamos");

    for (const { page } of [igor, julia]) {
      await expect(page.getByRole("status", { name: "Agents working" })).toContainText("Atlas is thinking");
    }
    token.open();
    for (const { page } of [igor, julia]) {
      await expect(page.getByRole("status", { name: "Agents working" })).toContainText("Atlas is writing");
    }
    // The text is already in the stream, and still not in the Room.
    expect(model.streamed).toBe(streamed + 1);
    expect(await agentMessagesOf(igor.page)).toEqual([]);
    expect(await agentMessagesOf(julia.page)).toEqual([]);
    reply.open();
    for (const { page } of [igor, julia]) {
      await expect.poll(() => agentMessagesOf(page)).toEqual([SUMMARY]);
      await expect(page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
    }
  });

  // fails if: a restart of the run worker in the middle of a reply loses it, or posts it twice
  await test.step("5. the run worker restarts in the middle of a reply, which still arrives, once", async () => {
    if (!worker) throw new Error("the run worker is not up");
    const before = model.received;
    // The first attempt is held for good: only the restart ends it. The attempt on the new worker answers.
    model.willAnswer({ kind: "reply", text: "never sent", after: gate().opened });
    model.willAnswer({ kind: "reply", text: NEXT_STEPS });

    await mentionAtlas(igor.page, "liste os próximos passos");
    await model.requestArrived(before + 1);
    // #522: the first attempt is held before its first token.
    await expect(julia.page.getByRole("status", { name: "Agents working" })).toContainText("Atlas is thinking");

    await stopRunWorker(worker);
    expect(model.abandoned).toBe(1);
    worker = await startRunWorker(modelUrl);

    for (const { page } of [igor, julia]) {
      await expect.poll(() => agentMessagesOf(page), { timeout: 60_000 }).toEqual([SUMMARY, NEXT_STEPS]);
    }
    expect(model.received).toBe(before + 2);
  });

  // fails if: a person who closed the browser gets back without a message sent meanwhile, or with one twice
  await test.step("6. one closes and reopens the browser and gets exactly what they missed", async () => {
    const session = await julia.context.storageState();
    await julia.context.close();

    await send(igor.page, "Julia, the launch moved to 10am");
    await send(igor.page, "Ping me when the notes are up");

    const context = await browser.newContext({ baseURL: stackInfo().webUrl, storageState: session });
    const page = await context.newPage();
    await page.goto(roomPath);
    julia = { context, page };
    const everything = [
      "We ship on Friday",
      "Release notes by Thursday",
      "And support hears about it on Thursday afternoon",
      "@Atlas resuma o que combinamos",
      SUMMARY,
      "@Atlas liste os próximos passos",
      NEXT_STEPS,
      "Julia, the launch moved to 10am",
      "Ping me when the notes are up",
    ];
    await expect.poll(() => messagesOf(page)).toEqual(everything);
    await expect.poll(() => messagesOf(igor.page)).toEqual(everything);
  });

  // fails if: an Owner reads a Room they are not in and the access log does not say who, which Room and when
  await test.step("7. the Owner opens the Room without being a member, and the access shows in the log", async () => {
    const helena = await signedIn(browser, "Helena Prado");
    await openSidebarPage(helena.page, "Manage", "All Rooms");
    const opening = Date.now();
    await helena.page.getByRole("list", { name: "Rooms of the workspace" }).getByRole("link", { name: ROOM }).click();
    await expect(conversation(helena.page).getByText(SUMMARY)).toBeVisible();
    await expect(helena.page.getByRole("region", { name: "Read-only" })).toContainText(
      "You're reading as a workspace Owner",
    );

    await openSidebarPage(helena.page, "Manage", "All Rooms");
    await helena.page.getByRole("tab", { name: "Access log" }).click();
    const entry = helena.page.getByRole("list", { name: "Access log" }).getByRole("listitem").filter({ hasText: ROOM });
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText("Helena Prado");
    const openedAt = Date.parse((await entry.locator("time").getAttribute("datetime")) ?? "");
    expect(openedAt).toBeGreaterThanOrEqual(opening - 1_000);
    expect(openedAt).toBeLessThanOrEqual(Date.now());

    // Observability of #23: the runs of steps 4 and 5, done, each with its duration and estimated cost.
    await openSidebarPage(helena.page, "Manage", "Runs");
    const runs = helena.page.getByRole("listitem").filter({ hasText: ROOM });
    await expect(runs).toHaveCount(2);
    for (const run of await runs.all()) {
      await expect(run).toContainText("Done");
      await expect(run).toContainText(/\$0\.\d{4}/);
      await expect(run).not.toContainText("$0.0000");
    }

    // #311 (design/300-gate-audit/, Decision filter open): at 1440 × 900, the chosen option's mark sits left of its
    // name, as in every filter of the approved screens, on rows 35 high in the base scale; 39 in the interface role (#1310).
    await helena.page.setViewportSize({ width: 1440, height: 900 });
    await helena.page.getByRole("button", { name: "Decision: All decisions" }).click();
    const chosen = helena.page.getByRole("menuitemradio", { name: "All decisions", checked: true });
    const mark = await chosen.locator("svg").boundingBox();
    // The name's own box: its text sits in the item itself, whose box starts left of both.
    const nameX = await chosen.evaluate((item) => {
      const text = document.createTreeWalker(item, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      if (text !== null) range.selectNodeContents(text);
      return range.getBoundingClientRect().x;
    });
    expect(mark?.x ?? Number.POSITIVE_INFINITY).toBeLessThan(nameX);
    // Its layout height: the menu opens with a zoom, which a bounding box measures midway.
    expect(await chosen.evaluate((item) => item.clientHeight)).toBe(39);
    await helena.page.keyboard.press("Escape");
    await helena.context.close();
  });

  await igor.context.close();
  await julia.context.close();
});

/** The address of the demo's own Room, as the sidebar of a member links to it. */
async function demoRoomPath(page: Page) {
  const link = page.getByRole("list", { name: "Rooms" }).getByRole("link", { name: "Launch planning" });
  return (await link.getAttribute("href")) ?? "";
}

const RETRIED = "Summary again: notes on Thursday, launch on Friday at 10am.";

// fails if: with the model provider down the Room hangs on "is thinking", shows the technical reason, or posts nothing
// fails if: Try again with the provider back does not bring the reply, or brings it twice
test("with the model provider down, the Room says the agent couldn't respond, and Try again brings the reply once", async ({
  browser,
}) => {
  const { page, context } = await signedIn(browser, "Igor Santos");
  const roomPath = await demoRoomPath(page);
  await page.goto(roomPath);
  const agentReplies = await agentMessagesOf(page);
  model.willAnswer({ kind: "status", status: 503 }, { kind: "status", status: 503 });

  await mentionAtlas(page, "resuma de novo");

  // #233 (ADR-0040): "couldn't respond", without the reason, which only the Owner's Runs show.
  const notice = page.getByRole("status", { name: "Atlas needs attention" });
  await expect(notice).toContainText("Atlas couldn't respond");
  await expect(notice).not.toContainText("model");
  await expect(page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
  expect(await agentMessagesOf(page)).toEqual(agentReplies);
  await send(page, "Never mind, I'll write it myself");

  const before = model.received;
  const reply = gate();
  model.willAnswer({ kind: "reply", text: RETRIED, after: reply.opened });
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(notice).toHaveCount(0);
  // #522: the retried reply is held before its first token.
  await expect(page.getByRole("status", { name: "Agents working" })).toContainText("Atlas is thinking");
  reply.open();

  await expect.poll(() => agentMessagesOf(page)).toEqual([...agentReplies, RETRIED]);
  await expect(page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
  expect(model.received).toBe(before + 1);
  // Read again from the server, not from what the page kept: the reply is in the Room's log once.
  await page.reload();
  await expect.poll(() => agentMessagesOf(page)).toEqual([...agentReplies, RETRIED]);
  await expect(page.getByRole("status", { name: "Atlas needs attention" })).toHaveCount(0);
  await context.close();
});

// #314: how a model writes, with a heading, a list, emphasis, a link and a table.
const FORMATTED = [
  "## Launch plan",
  "",
  "- Release notes by **Thursday**",
  "- Ship on Friday, see [the checklist](https://example.com/checklist)",
  "",
  "| Who | What |",
  "| --- | --- |",
  "| Julia | Release notes |",
].join("\n");

// fails if: an agent's reply shows its Markdown marks in the Room instead of the heading, the list, the link and the table
test("an agent's reply written in Markdown reads formatted in the Room", async ({ browser }) => {
  const { page, context } = await signedIn(browser, "Igor Santos");
  await page.goto(await demoRoomPath(page));
  model.willAnswer({ kind: "reply", text: FORMATTED });

  await mentionAtlas(page, "monte o plano");

  const reply = conversation(page).locator('[data-actor="agent"]').getByTestId("message-text").last();
  await expect(reply.getByRole("heading", { name: "Launch plan" })).toBeVisible();
  await expect(reply.getByRole("listitem")).toHaveText([
    "Release notes by Thursday",
    "Ship on Friday, see the checklist",
  ]);
  await expect(reply.getByRole("link", { name: "the checklist" })).toHaveAttribute("target", "_blank");
  await expect(reply.getByRole("row")).toHaveText(["WhoWhat", "JuliaRelease notes"]);
  expect(await reply.innerText()).not.toMatch(/\*\*|#|\|/);
  await context.close();
});

const LOOSE_LISTS = ["1. Freeze the scope", "", "2. Warn support", "", "- Julia", "", "- Igor"].join("\n");

// fails if: a list with blank lines between its items loses its numbers and bullets, which only the browser's styles show
test("an agent's list with blank lines between its items keeps its numbers and bullets", async ({ browser }) => {
  const { page, context } = await signedIn(browser, "Igor Santos");
  await page.goto(await demoRoomPath(page));
  model.willAnswer({ kind: "reply", text: LOOSE_LISTS });

  await mentionAtlas(page, "liste os passos");

  const reply = conversation(page).locator('[data-actor="agent"]').getByTestId("message-text").last();
  await expect(reply.getByRole("listitem")).toHaveText(["Freeze the scope", "Warn support", "Julia", "Igor"]);
  // An item draws its marker only while it is displayed as a list item.
  const markers = await reply
    .getByRole("listitem")
    .evaluateAll((items) =>
      items.map((item) => [getComputedStyle(item).display, getComputedStyle(item).listStyleType]),
    );
  expect(markers).toEqual([
    ["list-item", "decimal"],
    ["list-item", "decimal"],
    ["list-item", "disc"],
    ["list-item", "disc"],
  ]);
  await context.close();
});

// fails if: a person of another workspace can open the demo Room by its address
test("a person outside the demo workspace cannot open the Room", async ({ browser }) => {
  const igor = await signedIn(browser, "Igor Santos");
  const path = await demoRoomPath(igor.page);
  await igor.context.close();
  const { page, context } = await signedIn(browser, "Carla Dias");

  await page.goto(path);

  await expect(page.getByRole("heading", { name: "Room not found" })).toBeVisible();
  await expect(conversation(page)).toHaveCount(0);
  await context.close();
});

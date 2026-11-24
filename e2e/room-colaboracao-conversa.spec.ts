import { expect, type Page } from "@playwright/test";
import { createAgentKnowing } from "./support/agent-knowledge.ts";
import {
  api,
  bodyOf,
  citationCard,
  test as collaboration,
  composer,
  conversation,
  createRoom,
  gate,
  leaveCitation,
  messages,
  onlineFace,
  openCitation,
  type Person,
  send,
  syncedSource,
  tick,
} from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";

// The live conversation among people, from the QA of 2026-10-26: three people in browsers of their own, in a Room
// of their own per test. The journeys that QA found broken belong to the issues that fix them (#466, #473, #495,
// #496) and are not here. The file's name sorts after library-na-room.spec.ts, which connects Notion itself: Playwright
// runs the files in name order, on one stack.

type Room = { igor: Person; julia: Person; helena: Person; path: string };

const test = collaboration.extend<{ room: Room }>({
  room: async ({ signIn }, use) => {
    const [igor, julia, helena] = await Promise.all([
      signIn("Igor Santos"),
      // Playwright's offline switch leaves an established SSE connection alive on localhost: Julia's page can be
      // told to drop the real one, as a network that goes away does.
      signIn("Julia Reis", (context) =>
        context.addInitScript(() => {
          const NativeEventSource = window.EventSource;
          let source: EventSource | undefined;
          window.EventSource = class extends NativeEventSource {
            constructor(url: string | URL, options?: EventSourceInit) {
              super(url, options);
              source = this;
            }
          };
          document.addEventListener("e2e-drop-stream", () => {
            if (!source) throw new Error("The real SSE connection was not opened");
            source.close();
            source.dispatchEvent(new Event("error"));
          });
        }),
      ),
      signIn("Helena Prado"),
    ]);
    const path = await createRoom(igor.page, `Conversation ${crypto.randomUUID().slice(0, 8)}`);
    await conversation(igor.page).getByRole("button", { name: "Add people" }).click();
    const people = igor.page.getByRole("region", { name: /^Add people to / });
    await people.getByText("julia@northwind.test").click();
    await people.getByText("helena@northwind.test").click();
    await people.getByRole("button", { name: "Add 2 members" }).click();
    await expect(people).toHaveCount(0);
    await Promise.all([julia.page.goto(path), helena.page.goto(path)]);
    for (const person of [igor, julia, helena]) await expect(composer(person.page)).toBeVisible();
    await use({ igor, julia, helena, path });
  },
});

/** The `seq` of each message the page shows, in its order. */
const seqsOf = (page: Page) =>
  conversation(page)
    .locator("article[data-seq]")
    .evaluateAll((articles) => articles.map((article) => Number(article.getAttribute("data-seq"))));

/** The person's link to the Room at `path`, in their list of Rooms. */
const roomLink = (page: Page, path: string) => page.getByRole("list", { name: "Rooms" }).locator(`a[href="${path}"]`);

/** Takes the person to a Room of their own, away from the journey's: a Room they create for it. */
async function away(person: Person) {
  const name = `Elsewhere ${crypto.randomUUID().slice(0, 8)}`;
  const room = await bodyOf<{ id: string }>(await api(person, "POST", "/rooms", { name }), 201);
  await person.page.goto(`/rooms/${room.id}`);
  await expect(person.page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

/** Writes `count` messages from `person` into the Room at `path` through the API, five at a time. */
async function writeHistory(person: Person, path: string, count: number) {
  for (let offset = 0; offset < count; offset += 5) {
    const responses = await Promise.all(
      Array.from({ length: Math.min(5, count - offset) }, (_, step) =>
        api(person, "POST", `${path}/messages`, {
          eventId: crypto.randomUUID(),
          text: `History ${String(offset + step).padStart(3, "0")}`,
        }),
      ),
    );
    for (const response of responses) expect(response.status()).toBe(201);
  }
}

// fails if: people writing at the same time lose or duplicate a message, see different orders, or need a reload
test("two and three people receive simultaneous messages once in the same persisted order", async ({ room }) => {
  const pages = [room.igor.page, room.julia.page, room.helena.page] as const;
  for (let round = 0; round < 4; round++) {
    await Promise.all(
      (round === 0 ? pages.slice(0, 2) : pages).map((page, person) => send(page, `Round ${round} person ${person}`)),
    );
    for (const page of pages) await expect(messages(page)).toHaveCount([2, 5, 8, 11][round] ?? 0);
  }
  const order = await seqsOf(pages[0]);
  expect(order).toHaveLength(11);
  expect(new Set(order).size).toBe(11);
  expect(order.every((seq, index) => index === 0 || seq > (order[index - 1] ?? 0))).toBe(true);
  const expected = [
    "Round 0 person 0",
    "Round 0 person 1",
    "Round 1 person 0",
    "Round 1 person 1",
    "Round 1 person 2",
    "Round 2 person 0",
    "Round 2 person 1",
    "Round 2 person 2",
    "Round 3 person 0",
    "Round 3 person 1",
    "Round 3 person 2",
  ];
  for (const page of pages) {
    expect((await messages(page).allTextContents()).sort()).toEqual(expected);
    expect(await seqsOf(page)).toEqual(order);
  }
  for (const page of pages) {
    await page.reload();
    await expect(messages(page)).toHaveCount(11);
    expect(await seqsOf(page)).toEqual(order);
  }
});

// fails if: two people typing at once lose a name, or closing one tab takes the person offline while another is open
test("typing and presence distinguish people from their multiple tabs", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  await expect(onlineFace(igor.page, "Julia Reis")).toHaveCount(1);
  await expect(onlineFace(igor.page, "Helena Prado")).toHaveCount(1);
  await expect(onlineFace(igor.page, "Igor Santos")).toHaveCount(0);
  await Promise.all([composer(igor.page).fill("Draft one"), composer(julia.page).fill("Draft two")]);
  const typing = helena.page.getByRole("status", { name: "Typing" });
  await expect(typing).toContainText("Igor Santos");
  await expect(typing).toContainText("Julia Reis");
  await expect(typing).not.toContainText("Helena Prado");
  await Promise.all([composer(igor.page).press("Enter"), composer(julia.page).press("Enter")]);
  await expect(messages(helena.page)).toHaveCount(2);
  await expect(typing).toHaveCount(0);

  const secondTab = await julia.context.newPage();
  await secondTab.goto(path);
  await expect(messages(secondTab)).toHaveCount(2);
  await expect(onlineFace(igor.page, "Julia Reis")).toHaveCount(1);
  await julia.page.close();
  await send(igor.page, "Delivered to the remaining tab");
  await expect(messages(secondTab)).toHaveCount(3);
  await expect(messages(secondTab).last()).toHaveText("Delivered to the remaining tab");
  await expect(onlineFace(igor.page, "Julia Reis")).toHaveCount(1);
  await secondTab.close();
  await expect(onlineFace(igor.page, "Julia Reis")).toHaveCount(0);
  await expect(onlineFace(igor.page, "Helena Prado")).toHaveCount(1);
});

// fails if: a page that lost its connection does not resume from its cursor, or its offline outbox loses or repeats
test("a network drop replays missed messages and sends the offline outbox once without reloading", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  await send(igor.page, "Before the drop");
  await expect(messages(julia.page)).toHaveCount(1);
  const roomId = path.split("/").at(-1);
  const log = await bodyOf<{ events: Array<{ seq: number }> }>(await api(julia, "GET", `${path}/events`), 200);
  const lastSeen = log.events.at(-1)?.seq;
  // The Room's last event is the message Julia's page shows: the last seq her client saw before the drop.
  expect(await seqsOf(julia.page)).toEqual([lastSeen]);
  const connections: string[] = [];
  let historyReads = 0;
  julia.page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/realtime") connections.push(url.search);
    if (url.pathname.endsWith("/events")) historyReads++;
  });
  await julia.context.setOffline(true);
  await julia.page.evaluate(() => document.dispatchEvent(new Event("e2e-drop-stream")));
  try {
    await expect(julia.page.getByRole("status", { name: "Connection" })).toContainText("You're offline.");
    await send(igor.page, "During the drop, one");
    await send(helena.page, "During the drop, two");
    await expect(messages(igor.page)).toHaveCount(3);
    await expect(messages(julia.page)).toHaveCount(1);
    await send(julia.page, "Written offline");
    await expect(messages(julia.page)).toHaveCount(2);
  } finally {
    await julia.context.setOffline(false);
  }
  for (const page of [igor.page, julia.page, helena.page]) {
    await expect(messages(page)).toHaveText([
      "Before the drop",
      "During the drop, one",
      "During the drop, two",
      "Written offline",
    ]);
    await expect(
      conversation(page).locator('article[data-state="sending"], article[data-state="notSent"]'),
    ).toHaveCount(0);
  }
  await expect(julia.page.getByRole("status", { name: "Connection" })).toHaveCount(0);
  // The reconnection resumes from Julia's cursor, "<roomId>:<the last seq she saw>", instead of reading the history
  // again: a cursor further back would replay what she has, one further on would skip what she missed.
  expect(new URLSearchParams(connections[0]).getAll("room")).toEqual([`${roomId}:${lastSeen}`]);
  expect(historyReads).toBe(0);
  expect(await seqsOf(julia.page)).toEqual(await seqsOf(igor.page));
  await julia.page.reload();
  await expect(messages(julia.page)).toHaveCount(4);
});

// fails if: choosing a person by keyboard sends early, the mention marks someone else, or reading does not last
test("keyboard person mentions notify only their target and reading clears the marker durably", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  await Promise.all([away(julia), away(helena)]);
  await send(igor.page, "An ordinary unread message");
  await expect(roomLink(julia.page, path).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
  await composer(igor.page).pressSequentially("@Jul");
  await expect(
    igor.page.getByRole("listbox", { name: "Mention" }).getByRole("option", { name: "Julia Reis", exact: true }),
  ).toBeVisible();
  await composer(igor.page).press("ArrowDown");
  await composer(igor.page).press("Tab");
  await expect(composer(igor.page)).toHaveValue(/^@Julia Reis\s*$/);
  await expect(composer(igor.page)).toBeFocused();
  await expect(messages(igor.page)).toHaveCount(1);
  await composer(igor.page).pressSequentially(" a person mention");
  await composer(igor.page).press("Enter");
  await expect(roomLink(julia.page, path).getByRole("img", { name: "Mentioned", exact: true })).toBeVisible();
  await expect(roomLink(helena.page, path).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
  const read = julia.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api${path}/read` &&
      response.request().method() === "POST" &&
      response.ok(),
  );
  await openSidebarPage(julia.page, "Work", { href: path });
  await read;
  await expect(
    conversation(julia.page).locator('article[data-mentions-you="true"]').getByTestId("message-text"),
  ).toHaveText([/^@Julia Reis\s+a person mention$/]);
  await expect(roomLink(julia.page, path).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
  await julia.page.reload();
  await expect(messages(julia.page)).toHaveCount(2);
  await expect(roomLink(julia.page, path).getByRole("img", { name: "Mentioned", exact: true })).toHaveCount(0);
  const list = await bodyOf<{ rooms: Array<{ id: string; mentioned: boolean }> }>(
    await api(julia, "GET", "/rooms"),
    200,
  );
  expect(list.rooms.find((entry) => path.endsWith(entry.id))?.mentioned).toBe(false);
});

// fails if: editing or pasting sends early, a blank message is stored, or the length limit loses the draft
test("the composer preserves keyboard edits and pasted text and enforces empty and long message limits", async ({
  room,
}) => {
  const { igor, julia } = room;
  const box = composer(igor.page);
  // #1295: with nothing to send, Send is disabled and Enter does nothing, without an error.
  await expect(igor.page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await box.press("Enter");
  await expect(igor.page.getByRole("alert")).toHaveCount(0);
  await expect(messages(julia.page)).toHaveCount(0);
  await box.fill("  \n  ");
  await box.press("Enter");
  await expect(messages(julia.page)).toHaveCount(0);
  await box.fill("");
  await box.pressSequentially("First line");
  await box.press("Shift+Enter");
  await box.pressSequentially("Second line");
  await expect(box).toHaveValue("First line\nSecond line");
  await expect(messages(julia.page)).toHaveCount(0);
  await box.press("Control+a");
  // One insertion, so one step to undo: how the browser groups keystrokes into steps varies with timing.
  await igor.page.keyboard.insertText("Replacement");
  await box.press("Control+z");
  await expect(box).toHaveValue("First line\nSecond line");
  await box.press("Control+Shift+z");
  await expect(box).toHaveValue("Replacement");
  await igor.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const pasted = "**Pasted Markdown**\n> A quotation\n<script>window.pasteExecuted=true</script>";
  await igor.page.evaluate((text) => navigator.clipboard.writeText(text), pasted);
  await box.press("Control+a");
  await box.press("Control+v");
  await expect(box).toHaveValue(pasted);
  await box.press("Enter");
  await expect(messages(julia.page)).toHaveCount(1);
  // A person's message is shown as written: neither Markdown nor HTML.
  expect(await messages(julia.page).first().textContent()).toBe(pasted);
  await expect(messages(julia.page).locator("script, strong, blockquote")).toHaveCount(0);
  await box.fill("x".repeat(20_001));
  await box.press("Enter");
  await expect(igor.page.getByRole("alert")).toContainText("This message is too long.");
  expect((await box.inputValue()).length).toBe(20_001);
  await expect(messages(julia.page)).toHaveCount(1);
  await box.press("Backspace");
  expect((await box.inputValue()).length).toBe(20_000);
  await box.press("Enter");
  await expect(messages(julia.page)).toHaveCount(2);
  expect((await messages(julia.page).last().textContent())?.length).toBe(20_000);
  await expect(box).toHaveValue("");
  await julia.page.reload();
  await expect(messages(julia.page)).toHaveCount(2);
});

// fails if: paging back skips, repeats or reorders stored messages, or loses one that arrived live meanwhile
test("long history paginates to the start while live messages keep arriving in the same order", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  await away(julia);
  await writeHistory(igor, path, 125);
  await expect(messages(igor.page)).toHaveCount(125);
  await openSidebarPage(julia.page, "Work", { href: path });
  await expect(messages(julia.page)).toHaveCount(50);
  const read = await conversation(julia.page).evaluate((element) => {
    element.scrollTop = 0;
    const first = element.querySelector("article[data-seq]");
    return {
      seq: first?.getAttribute("data-seq"),
      top: first?.querySelector('[data-testid="message-text"]')?.getBoundingClientRect().top ?? Number.NaN,
    };
  });
  await expect(messages(julia.page)).toHaveCount(100);
  // #111, #468, #927: anchor the text being read; joining the preceding group can remove the article's header.
  // The same 1 px guarantee applies even though the lines off screen were only guessed.
  const after = await conversation(julia.page)
    .locator(`article[data-seq="${read.seq}"]`)
    .getByTestId("message-text")
    .evaluate((text) => text.getBoundingClientRect().top);
  expect(Math.abs(after - read.top)).toBeLessThanOrEqual(1);
  await send(helena.page, "Live during the paging");
  await expect(messages(julia.page)).toHaveCount(101);
  await conversation(julia.page).evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(messages(julia.page)).toHaveCount(126);
  // Each message once; the history is written five at a time, so its seq order is not its numbering.
  const texts = await messages(julia.page).allTextContents();
  expect([...texts].sort()).toEqual([
    ...Array.from({ length: 125 }, (_, index) => `History ${String(index).padStart(3, "0")}`),
    "Live during the paging",
  ]);
  expect(texts.at(-1)).toBe("Live during the paging");
  expect(texts).toEqual(await messages(igor.page).allTextContents());
  const seqs = await seqsOf(julia.page);
  expect(seqs).toHaveLength(126);
  expect(seqs.every((seq, index) => index === 0 || seq > (seqs[index - 1] ?? 0))).toBe(true);
  await send(julia.page, "After reading the history");
  for (const page of [igor.page, julia.page, helena.page]) await expect(messages(page)).toHaveCount(127);
});

/** #758: the agent of the cited answer, which knows the handbook the Room reads. */
const ARCHIVIST = { name: "Archivist", description: "Answers from the shared handbook." };

// fails if: a mention of an agent loses, for anyone in the Room, its Markdown, its citation or the request it answers
test("an agent mention delivers one formatted cited answer to all three people", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  const model = new FakeModel();
  model.willCheck(() => "supported");
  let worker: Service | undefined;
  try {
    worker = await startRunWorker(await model.start());
    await syncedSource(helena.page, "Notion", "Handbook");
    await helena.page.goto("/library/collections");
    await helena.page.getByRole("button", { name: "Create Collection", exact: true }).click();
    await helena.page.getByRole("button", { name: "Expand Notion" }).click();
    await tick(helena.page.getByRole("checkbox", { name: "Handbook", exact: true }));
    const collection = `Handbook ${crypto.randomUUID().slice(0, 8)}`;
    await helena.page.getByRole("textbox", { name: "Name", exact: true }).fill(collection);
    // #931: Restricted, so the Room reads it only through the access given below.
    await helena.page.getByRole("combobox", { name: "Audience", exact: true }).selectOption("Restricted");
    await helena.page.getByRole("button", { name: "Create collection", exact: true }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: collection })).toBeVisible();
    await helena.page.getByRole("button", { name: "Give access", exact: true }).click();
    const access = helena.page.getByRole("dialog", { name: `Give access to ${collection}` });
    for (const name of ["Igor Santos", "Julia Reis"])
      await tick(access.getByRole("checkbox", { name: new RegExp(name) }));
    await access.getByRole("button", { name: "Give access", exact: true }).click();
    await expect(access).toHaveCount(0);
    // #758 (ADR-0082): the Room reads the handbook through an agent that knows it, which Igor adds.
    await createAgentKnowing(helena.page, ARCHIVIST.name, ARCHIVIST.description, [collection]);
    await conversation(igor.page).getByRole("button", { name: "Add agent" }).click();
    const agents = igor.page.getByRole("region", { name: /^Add agents to / });
    // An agent that brings Collections shows what it brings.
    await agents.getByText(`Brings ${collection}`, { exact: true }).click();
    await agents.getByRole("button", { name: "Add 1 agent" }).click();
    await expect(agents).toHaveCount(0);
    const settings = igor.page.getByRole("complementary", { name: "Room details" });
    if (!(await settings.isVisible())) await igor.page.getByTitle("Open Room details", { exact: true }).click();
    // #886: the panel icon, with the panel open: it closes, and says so.
    const detailsIcon = igor.page.getByRole("button", { name: "Room details", exact: true });
    await expect(detailsIcon).toHaveAttribute("aria-expanded", "true");
    await detailsIcon.click();
    await expect(settings).toHaveCount(0);
    await expect(detailsIcon).toHaveAttribute("aria-expanded", "false");
    await helena.page.goto(path);
    await expect(composer(helena.page)).toBeVisible();

    let citedTitle = "";
    let citedSnippet = "";
    const reply = gate();
    model.willAnswer(
      { kind: "tool_call", name: "search_library", args: { query: "handbook holidays" } },
      {
        kind: "reply",
        after: reply.opened,
        text: (chunks) => {
          const chunk = chunks[0];
          if (!chunk) throw new Error("The real search returned no source");
          citedTitle = chunk.title;
          citedSnippet = chunk.text;
          return `## Shared plan\n\n- **Read** the handbook\n\n> A shared quotation\n\n\`\`\`ts\nconst shared = true;\n\`\`\`\n\n[Checklist](https://example.com/checklist) :cite[${chunk.ref}]`;
        },
      },
    );
    await composer(igor.page).pressSequentially("@Arch");
    await expect(
      igor.page.getByRole("listbox", { name: "Mention" }).getByRole("option", { name: /^Archivist/ }),
    ).toBeVisible();
    // Enter chooses Archivist in the list; it does not send yet.
    await composer(igor.page).press("Enter");
    expect(model.received).toBe(0);
    await composer(igor.page).pressSequentially(" a question about the handbook");
    await composer(igor.page).press("Enter");
    for (const page of [igor.page, julia.page, helena.page]) {
      await expect(page.getByRole("status", { name: "Agents working" })).toContainText("Archivist");
      await expect(conversation(page).locator('article[data-actor="agent"]')).toHaveCount(0);
    }
    await send(julia.page, "The conversation goes on during the answer");
    reply.open();
    for (const page of [igor.page, julia.page, helena.page]) {
      const answer = conversation(page).locator('article[data-actor="agent"]');
      await expect(answer).toHaveCount(1);
      // #851: agents keep their identity in the open response, with Copy reachable by keyboard; #1304: in the
      // message's one action bar, which the focus shows.
      const identity = answer.locator("p").filter({ has: page.getByText("Agent", { exact: true }) });
      await expect(identity).toBeVisible();
      await expect(identity).toHaveText(/^Archivist\s*Agent\s*v1/);
      await expect(answer.getByText("Agent", { exact: true })).toBeVisible();
      await answer.getByRole("button", { name: "Copy message" }).focus();
      await expect(answer.getByRole("group", { name: "Message actions" })).toBeVisible();
      await expect(answer.locator("[data-message-actions]")).toHaveCSS("opacity", "1");
      // #1297: the conversation column is max-w-5xl, 1024 px.
      expect(await conversation(page).evaluate((log) => log.getBoundingClientRect().width)).toBeLessThanOrEqual(1024);
      await expect(answer.getByRole("heading", { name: "Shared plan" })).toBeVisible();
      await expect(answer.locator("strong")).toHaveText("Read");
      await expect(answer.getByRole("blockquote")).toHaveText("A shared quotation");
      await expect(answer.locator("pre code")).toContainText("const shared = true;");
      await expect(answer.getByRole("link", { name: "Checklist", exact: true })).toHaveAttribute(
        "rel",
        "noopener noreferrer",
      );
      await expect(answer.getByRole("link", { name: `Source 1: ${citedTitle}, Notion`, exact: true })).toBeVisible();
      // #435: the sources fold to their count, which opens them in Room context.
      await answer.getByRole("button", { name: "1 source" }).click();
      const context = page.getByRole("complementary", { name: "Sources" });
      await expect(context.getByRole("region", { name: "Sources" }).getByRole("listitem")).toHaveCount(1);
      await context.getByRole("button", { name: "Close Sources" }).click();
      await expect(answer.getByRole("button", { name: /^Go to the request of Igor Santos:/ })).toHaveCount(1);
      await expect(page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
    }
    const citation = julia.page.getByRole("link", { name: `Source 1: ${citedTitle}, Notion`, exact: true });
    await citation.hover();
    await expect(citationCard(julia.page).getByRole("blockquote")).toHaveText(citedSnippet);
    await julia.context.route("https://app.notion.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Source</title>" }),
    );
    const origin = await openCitation(julia.page, citation);
    await expect(origin).toHaveURL(/^https:\/\/app\.notion\.com\//);
    await origin.close();
    await leaveCitation(julia.page);
    // Igor's request, by its seq: the one message the quote leads to, among the others of the conversation.
    const request = conversation(julia.page)
      .locator('article[data-actor="person"]')
      .filter({ has: julia.page.getByTestId("message-text").filter({ hasText: "a question about the handbook" }) });
    await expect(request).toHaveAttribute("data-seq", /^\d+$/);
    const requestSeq = await request.getAttribute("data-seq");
    await julia.page.getByRole("button", { name: /^Go to the request of Igor Santos:/ }).click();
    await expect(conversation(julia.page).locator('article[data-highlighted="true"]')).toHaveAttribute(
      "data-seq",
      requestSeq ?? "",
    );
    await julia.page.reload();
    await expect(conversation(julia.page).locator('article[data-actor="agent"]')).toHaveCount(1);
  } finally {
    if (worker) await stopRunWorker(worker);
    await model.stop();
  }
});

// fails if: the other person needs a reload to see a message; the browsers' marks also measure Enter to their next frame
test("two people exchange messages live and measure delivery to the other person's next frame", async ({
  room,
}, info) => {
  const samples: number[] = [];
  for (let index = 0; index < 10; index++) {
    const sender = index % 2 === 0 ? room.igor.page : room.julia.page;
    const receiver = index % 2 === 0 ? room.julia.page : room.igor.page;
    await composer(sender).fill(`Sample ${index}`);
    await receiver.evaluate(
      ({ count, mark }) => {
        const log = document.querySelector('[role="log"]');
        if (!log) throw new Error("The conversation is not open");
        const observer = new MutationObserver(() => {
          if (log.querySelectorAll('[data-testid="message-text"]').length !== count) return;
          observer.disconnect();
          requestAnimationFrame(() => performance.mark(mark));
        });
        observer.observe(log, { childList: true, subtree: true });
      },
      { count: index + 1, mark: `received-${index}` },
    );
    await sender.evaluate((mark) => {
      document.addEventListener("keydown", () => performance.mark(mark), { once: true, capture: true });
    }, `sent-${index}`);
    await composer(sender).press("Enter");
    const timestamp = (page: Page, name: string) =>
      page.evaluate((mark) => {
        const entry = performance.getEntriesByName(mark).at(-1);
        return entry ? performance.timeOrigin + entry.startTime : 0;
      }, name);
    await expect.poll(() => timestamp(receiver, `received-${index}`)).toBeGreaterThan(0);
    const latency = (await timestamp(receiver, `received-${index}`)) - (await timestamp(sender, `sent-${index}`));
    samples.push(Math.round(latency));
    await expect(messages(room.helena.page)).toHaveCount(index + 1);
  }
  expect(samples).toHaveLength(10);
  expect(samples.every((sample) => sample >= 0)).toBe(true);
  // Only the times, in the report: no threshold here, as the machine running the journeys varies.
  await info.attach("enter-to-peer-frame-ms", { body: JSON.stringify(samples), contentType: "application/json" });
});

// fails if: two tabs of one person writing alongside another person duplicate an echo or clash on an event
test("two tabs of one person send concurrently with another person without duplicate echoes", async ({ room }) => {
  const { igor, julia, helena, path } = room;
  const secondTab = await igor.context.newPage();
  await secondTab.goto(path);
  await expect(composer(secondTab)).toBeVisible();
  await Promise.all([
    send(igor.page, "Same person, first tab"),
    send(secondTab, "Same person, second tab"),
    send(julia.page, "Another person at the same time"),
  ]);
  for (const page of [igor.page, secondTab, julia.page, helena.page]) {
    await expect(messages(page)).toHaveCount(3);
    expect((await messages(page).allTextContents()).sort()).toEqual([
      "Another person at the same time",
      "Same person, first tab",
      "Same person, second tab",
    ]);
    await expect(conversation(page).locator('article[data-state="sending"]')).toHaveCount(0);
  }
  await secondTab.reload();
  await expect(messages(secondTab)).toHaveCount(3);
  expect(await messages(secondTab).allTextContents()).toEqual(await messages(julia.page).allTextContents());
});

import { readFile } from "node:fs/promises";
import { type ReceivedSpan, startOtlpReceiver } from "@agora/telemetry/testing";
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { changeAgentKnowledge, createAgentKnowing } from "./support/agent-knowledge.ts";
import { composer } from "./support/collaboration.ts";
import { FakeModel, type ReadChunk } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #312: the walkthrough of the epic "Permissões e gate", the six steps of #3's demo, on the real stack: the Owner, the
// admin of a Room and a person in three browser contexts; fakes only for the third parties, as in the Library's
// walkthrough, and the Output Checker answered by the same fake model provider (#302). The people and the Room come
// from the permissions' demo data (`bun run demo:seed:permissions`).
//
// The demo of #313 runs where the Library's (#262) ran, on its Connections: this journey does the same, after
// `library-na-room.spec.ts`, which connects Notion and Drive in the workspace (the journeys run one at a time, in the
// order of their files, on one stack). Run alone, it fails at the first step that needs a source.

const ROOM = "Sales desk";
/** The Collection of Drive's "Partners", which Bruno loses in step 3. */
const SALES = "Sales playbook";
/** The Collection the Library's journey gave Atlas, before this one. */
const LIBRARY_HANDBOOK = "Company handbook";
/** The Collection of Notion's "Handbook", which Bruno never gets. */
const PEOPLE = "People handbook";
/** A message the admin writes after Bruno's suspension: nothing that reaches Bruno may carry it. */
const CANARY = "canary-312-after-the-suspension";
/** A message written before it: Bruno gets it, which proves the recording of what reaches him works. */
const BEFORE = "marker-312-before-the-suspension";
/**
 * The reply of step 5's first generation, which the gate refuses: it never reaches the Room. It writes what a page of
 * the Collection the admin takes out says, and cites nothing: no citation falls outside the Room (G4), and only the
 * version of the permissions it was generated with tells the gate it no longer holds (G5).
 */
const FIRST_GENERATION = "first-generation-312: the holidays are in the People handbook.";
/**
 * The reply of the generation done again, without the Collection the admin took out of the Room. It cites what the
 * Room still reads: the classifier scores only a reply with sources (#302).
 */
const REDONE_GENERATION = "This Room's Collections speak of partners, not of holidays.";

const model = new FakeModel();
let worker: Service | undefined;
let telemetry: Awaited<ReturnType<typeof startOtlpReceiver>> | undefined;

test.beforeAll(async () => {
  const modelUrl = await model.start();
  // #312: the classifier flags step 5's reply only, so the panel of step 6 shows one of each.
  model.willCheck((reply) => (reply.includes(REDONE_GENERATION) ? "unsupported" : "supported"));
  telemetry = await startOtlpReceiver();
  worker = await startRunWorker(modelUrl, {
    // The Output Checker on, in shadow, on the same provider as the agents (#302, ADR-0057).
    OUTPUT_CHECKER_MODEL: "gpt-4.1-mini",
    OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
    OTEL_SERVICE_NAME: "agora-run-worker",
    OTEL_BSP_SCHEDULE_DELAY: "200",
  });
});

test.afterAll(async () => {
  if (worker) await stopRunWorker(worker);
  await telemetry?.close();
  await model.stop();
});

declare global {
  interface Window {
    /** Everything the page received from the API: each event of its streams and each body of its requests. */
    agoraReceived: string[];
    /** The type of each event of the page's streams, in the order they arrived. */
    agoraStreamEvents: string[];
    /** The page's streams, open or ended. */
    agoraStreams: EventSource[];
  }
}

/**
 * Keeps, from before the web's first line runs, everything the page receives over the network: the data of every
 * event of every stream, whatever its type, and the body of every request. What a person was sent is what this holds.
 */
function recordWhatArrives() {
  window.agoraReceived = [];
  window.agoraStreamEvents = [];
  window.agoraStreams = [];
  const NativeEventSource = window.EventSource;
  // The web listens to each type of event by name (`room.event`, `room.ended`…): each listener hears it through this.
  // One function for every listener, so the browser keeps it once per type however many listeners the web adds.
  const keep = (event: Event) => {
    if (!(event instanceof MessageEvent)) return;
    window.agoraReceived.push(String(event.data));
    window.agoraStreamEvents.push(event.type);
  };
  const listen = EventTarget.prototype.addEventListener;
  window.EventSource = class extends NativeEventSource {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(url, init);
      window.agoraStreams.push(this);
      Object.defineProperty(this, "addEventListener", {
        value: (type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
          listen.call(this, type, keep, options);
          listen.call(this, type, listener, options);
        },
      });
    }
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await nativeFetch(...args);
    void response
      .clone()
      .text()
      .then((body) => window.agoraReceived.push(body));
    return response;
  };
}

/** A browser of its own for the person, signed in through the sign-in page's "Sign in as…". */
async function signedIn(browser: Browser, name: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  await context.addInitScript(recordWhatArrives);
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return { context, page };
}

/** Everything the page received so far that carries `text`. */
const receivedWith = (page: Page, text: string) =>
  page.evaluate((wanted) => window.agoraReceived.filter((each) => each.includes(wanted)).length, text);

/** Ticks a checkbox as a person does: its input is visually hidden, and what they click is what holds it. */
async function tick(checkbox: Locator) {
  await checkbox.locator("..").click();
  await expect(checkbox).toBeChecked();
}

/** Creates the Restricted Collection `name` of the root `root` of `source`. */
async function createCollection(page: Page, name: string, source: "Notion" | "Google Drive", root: string) {
  await openSidebarPage(page, "Library", "Collections");
  await expect(page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
  await page.getByRole("button", { name: "Create Collection", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
  await page.getByRole("button", { name: `Expand ${source}` }).click();
  await tick(page.getByRole("checkbox", { name: root }));
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  // #931: Restricted, so only the access given by giveAccess lets a person read it.
  await page.getByRole("combobox", { name: "Audience" }).selectOption("Restricted");
  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

/** On a Collection's page, gives `person` access to it. */
async function giveAccess(page: Page, collection: string, person: string) {
  await page.getByRole("button", { name: "Give access" }).click();
  const access = page.getByRole("dialog", { name: `Give access to ${collection}` });
  await tick(access.getByRole("checkbox", { name: new RegExp(person) }));
  await access.getByRole("button", { name: "Give access" }).click();
  await expect(access).toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: person }),
  ).toBeVisible();
}

async function openRoom(page: Page) {
  await openSidebarPage(page, "Work", ROOM);
  await expect(page.getByRole("heading", { level: 1, name: ROOM })).toBeVisible();
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

/** The agents' messages in the conversation. */
const agentMessages = (page: Page) => conversation(page).locator('[data-actor="agent"]').getByTestId("message-text");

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

/** Room settings beside the conversation, opened when it is closed. */
async function showPanel(page: Page) {
  const panel = page.getByRole("complementary", { name: "Room details" });
  if (!(await panel.isVisible())) await page.getByTitle("Open Room details", { exact: true }).click();
  await expect(panel).toBeVisible();
  return panel;
}

/** An agent of the walkthrough that knows only the People handbook, to show the refused entry. */
const CLERK = { name: "Clerk", description: "Answers from the people handbook." };

/** Opens the Room's Agents and the step that adds one (#758: a Room has the Collections its agents know). */
async function openAddAgents(page: Page) {
  const panel = await showPanel(page);
  await panel.getByRole("button", { name: "Agents", exact: true }).click();
  await panel.getByRole("button", { name: "Add agent", exact: true }).click();
  return panel.getByRole("region", { name: `Add agents to ${ROOM}` });
}

/**
 * What the fake model does for one question: it asks for the agent's search with `query`, then answers with what
 * `reply` writes from the chunks the search returned, once `after` settles. Each reply's chunks are kept in what this
 * returns.
 */
function willSearch(query: string, reply: (chunks: ReadChunk[]) => string, after?: Promise<void>) {
  const read: ReadChunk[][] = [];
  model.willAnswer(
    { kind: "tool_call", name: "search_library", args: { query } },
    {
      kind: "reply",
      text: (chunks: ReadChunk[]) => {
        read.push(chunks);
        return reply(chunks);
      },
      ...(after && { after }),
    },
  );
  return read;
}

/** The lines the API logged, read whole from its log. */
async function apiLog(): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(stackInfo().apiLogFile, "utf8");
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

test("the six steps of the permissions and gate demo", async ({ browser }) => {
  const helena = await signedIn(browser, "Helena Prado");
  const julia = await signedIn(browser, "Julia Reis");
  const bruno = await signedIn(browser, "Bruno Martins");

  // fails if: the Owner cannot make the two Collections of the demo from the Library's sources, or Atlas does not bring
  // into the Room the one everyone in it reads once it knows it (ADR-0082)
  await test.step("the Owner makes two Collections, and Atlas learns the one everyone in the Room reads", async () => {
    await createCollection(helena.page, SALES, "Google Drive", "Partners");
    await giveAccess(helena.page, SALES, "Julia Reis");
    await giveAccess(helena.page, SALES, "Bruno Martins");
    await createCollection(helena.page, PEOPLE, "Notion", "Handbook");
    await giveAccess(helena.page, PEOPLE, "Julia Reis");

    await openRoom(julia.page);
    // The Library's journey, which this one goes on from, gave Atlas its handbook, which Bruno does not read: Atlas is
    // suspended here (ADR-0082). One edit trades it for the Collection everyone here reads, and Atlas comes back.
    await changeAgentKnowledge(helena.page, "Atlas", { add: [SALES], remove: [LIBRARY_HANDBOOK] });
    await expect(conversation(julia.page).getByText(`Atlas brought ${SALES}`)).toBeVisible();
  });

  // fails if: the admin can add someone without access to a Collection of the Room, on the screen or straight through
  // the API, is not offered to ask for it, or the request does not email the Owner (the LogMailer, without a provider,
  // says it did not send it)
  await test.step("1. the admin cannot add Igor, who lacks a Collection of the Room, and asks for his access", async () => {
    const panel = await showPanel(julia.page);
    const peopleSection = panel
      .getByRole("navigation", { name: "Room details sections" })
      .getByRole("button", { name: "People", exact: true });
    await peopleSection.click();
    await expect(peopleSection).toHaveAttribute("aria-current", "location");
    await panel.getByRole("button", { name: "Add people" }).click();
    const dialog = julia.page.getByRole("region", { name: /^Add people to / });
    const igor = dialog
      .getByRole("listitem")
      .filter({ has: julia.page.getByRole("checkbox", { name: /Igor Santos/ }) });
    await expect(igor.getByRole("checkbox")).toBeDisabled();
    await expect(igor.getByText(`Missing access · ${SALES}`)).toBeVisible();
    await igor.getByRole("button", { name: "Request access" }).click();
    await expect(igor.getByRole("button", { name: "Requested" })).toBeDisabled();
    // The focus stays in the step after the request (#421): Esc closes the panel.
    await julia.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The screen only shows the refusal: the API itself refuses the entry, whoever sends it.
    const { webUrl } = stackInfo();
    const roomId = new URL(julia.page.url()).pathname.split("/").at(-1);
    const candidates = await julia.context.request.get(`${webUrl}/api/rooms/${roomId}/candidates`);
    expect(candidates.status()).toBe(200);
    const { people }: { people: Array<{ userId: string; name: string }> } = await candidates.json();
    const entry = await julia.context.request.post(`${webUrl}/api/rooms/${roomId}/members`, {
      headers: { origin: new URL(webUrl).origin },
      data: { eventId: crypto.randomUUID(), userId: people.find((person) => person.name === "Igor Santos")?.userId },
    });
    expect(entry.status()).toBe(409);
    const refusal: { code: string; collections: Array<{ name: string }> } = await entry.json();
    expect([refusal.code, refusal.collections.map((collection) => collection.name)]).toEqual([
      "missing_access",
      [SALES],
    ]);

    // One email to the one Owner: the line says only its kind (ADR-0014).
    await expect
      .poll(async () => (await apiLog()).filter((line) => line.kind === "access_request").map((line) => line.msg))
      .toEqual(["email not sent: no provider configured"]);
  });

  // fails if: an agent that knows a Collection a member lacks enters the Room, or the step does not name who lacks it
  await test.step("2. the admin cannot add an agent that knows a Collection Bruno lacks, and sees his name", async () => {
    await createAgentKnowing(helena.page, CLERK.name, CLERK.description, [PEOPLE]);
    const step = await openAddAgents(julia.page);
    // An agent that brings Collections shows what it brings: it is chosen by its name.
    await step.getByText(`Brings ${PEOPLE}`, { exact: true }).click();
    const refused = step.getByRole("status", { name: `${CLERK.name} can't join` });
    await expect(refused).toBeVisible();
    await expect(refused).toContainText("Bruno Martins");
    await expect(step.getByRole("button", { name: "Add 1 agent" })).toHaveCount(0);
    await step.getByRole("button", { name: "Back" }).click();
    await expect(step).toHaveCount(0);
    await expect(conversation(julia.page).getByText(`Julia Reis added ${CLERK.name}`)).toHaveCount(0);
    await openRoom(helena.page);
  });

  // fails if: Bruno's open Room keeps showing the conversation after his grant is taken, the admin does not see the
  // line and the mark, or anything written after the suspension reaches Bruno, on the screen or over the network
  await test.step("3. the Owner takes Bruno's access with the Room open: his screen changes at once", async () => {
    await openRoom(bruno.page);
    await send(julia.page, BEFORE);
    await expect(conversation(bruno.page).getByText(BEFORE)).toBeVisible();
    expect(await receivedWith(bruno.page, BEFORE)).toBeGreaterThan(0);
    // Nothing is written in the Room between the marker and the suspension: what arrives after this is its doing.
    const streamEventsBefore = await bruno.page.evaluate(() => window.agoraStreamEvents.length);

    await openSidebarPage(helena.page, "Library", "Collections");
    await expect(helena.page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
    await helena.page.getByRole("listitem", { name: SALES }).getByRole("button", { name: SALES, exact: true }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: SALES })).toBeVisible();
    await helena.page
      .getByRole("list", { name: "People with access" })
      .getByRole("listitem", { name: "Bruno Martins" })
      .getByRole("button", { name: "Remove" })
      .click();
    await helena.page
      .getByRole("alertdialog", { name: "Remove Bruno Martins's access?" })
      .getByRole("button", { name: "Remove access" })
      .click();

    await expect(bruno.page.getByRole("heading", { level: 2, name: "No access" })).toBeVisible();
    await expect(bruno.page.getByText(`Your access to ${ROOM} changed while you had it open.`)).toBeVisible();
    await expect(conversation(bruno.page)).toHaveCount(0);
    await expect(
      bruno.page
        .getByRole("list", { name: "Rooms" })
        .getByRole("link", { name: ROOM })
        .getByRole("img", { name: "No access", exact: true }),
    ).toBeVisible();
    await expect(
      conversation(julia.page).getByText(`Bruno Martins lost access to ${SALES} and is suspended`),
    ).toBeVisible();
    const panel = await showPanel(julia.page);
    const peopleSection = panel
      .getByRole("navigation", { name: "Room details sections" })
      .getByRole("button", { name: "People", exact: true });
    await peopleSection.click();
    await expect(peopleSection).toHaveAttribute("aria-current", "location");
    await expect(panel.getByRole("listitem", { name: /Bruno Martins/ })).toContainText("Suspended");

    await send(julia.page, CANARY);
    // Bruno's page reads its list of Rooms again, after the canary was written: the read the person makes now.
    const listRead = bruno.page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rooms");
    await bruno.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await listRead;
    await expect(bruno.page.getByRole("heading", { level: 2, name: "No access" })).toBeVisible();
    await expect(bruno.page.getByText(CANARY)).toHaveCount(0);
    expect(await receivedWith(bruno.page, CANARY)).toBe(0);
    // After the suspension, not one event of the Room reaches him, not even its own line: only the end of his stream.
    expect(
      await bruno.page.evaluate(
        (from) => window.agoraStreamEvents.slice(from).filter((type) => type === "room.event" || type === "room.ended"),
        streamEventsBefore,
      ),
    ).toEqual(["room.ended"]);
    // No stream of his is left open to bring it later.
    expect(await bruno.page.evaluate(() => window.agoraStreams.map((stream) => stream.readyState))).not.toContain(1);
  });

  // fails if: the agent searches a Collection the Room does not have, even when the Owner who asks reads it
  await test.step("4. the Owner asks in a Room with only one of the Collections, and the answer cites only it", async () => {
    await openRoom(helena.page);
    const read = willSearch("partner discount", (chunks) => {
      const chunk = chunks.find((each) => each.title === "Partner terms");
      return chunk ? `Partners get a 10% discount. :cite[${chunk.ref}]` : "The Room's Collections say nothing.";
    });
    await mentionAtlas(helena.page, "what discount do partners get?");
    await expect(agentMessages(helena.page)).toHaveCount(1);
    await expect(helena.page.getByRole("status", { name: "Agents working" })).toHaveCount(0);

    expect(read).toHaveLength(1);
    expect(new Set(read[0]?.map((chunk) => chunk.source))).toEqual(new Set(["google_drive"]));
    await expect(agentMessages(helena.page)).toHaveText(["Partners get a 10% discount. 1"]);
    await expect(
      agentMessages(helena.page).getByRole("link", { name: "Source 1: Partner terms, Google Drive" }),
    ).toBeVisible();
  });

  // fails if: the reply generated before the Room's Collections changed is posted, or reaches anyone in the Room, though
  // it cites nothing outside it (the gate compares the versions of the permissions, G5), or the run is not done again
  // without the Collection taken out; or its two generations are not in one trace
  await test.step("5. Atlas forgets a Collection while it answers: the reply is generated again", async () => {
    // Bruno is suspended, and the suspended do not count when the Room's Collections grow (#3, P1): Atlas stays active.
    await changeAgentKnowledge(helena.page, "Atlas", { add: [PEOPLE] });
    await expect(conversation(julia.page).getByText(`Atlas brought ${PEOPLE}`)).toBeVisible();

    const held = Promise.withResolvers<void>();
    const before = model.received;
    const first = willSearch(
      "holidays",
      (chunks) => {
        const read = chunks.some((each) => each.source === "notion");
        return read ? FIRST_GENERATION : "The first generation found no page of Notion.";
      },
      held.promise,
    );
    const again = willSearch("holidays", (chunks) => {
      const chunk = chunks.find((each) => each.title === "Partner terms");
      if (chunks.some((each) => each.source === "notion") || !chunk) return "The search did not return the Room's.";
      return `${REDONE_GENERATION} :cite[${chunk.ref}]`;
    });
    await mentionAtlas(julia.page, "when are the holidays?");
    // The search, then the reply the model holds.
    await model.requestArrived(before + 2);

    // The same Atlas, saved again without it: a new version, active in the Room, and the Room's permissions move.
    await changeAgentKnowledge(helena.page, "Atlas", { remove: [PEOPLE] });
    await expect(conversation(julia.page).getByText(`Atlas took ${PEOPLE} out`)).toBeVisible();
    await openRoom(helena.page);
    held.resolve();

    // Step 4's answer, then the one generated again: nothing in between.
    await expect(agentMessages(julia.page)).toHaveText(["Partners get a 10% discount. 1", `${REDONE_GENERATION} 1`]);
    await expect(julia.page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
    expect(first.map((chunks) => chunks.some((chunk) => chunk.source === "notion"))).toEqual([true]);
    expect(again.map((chunks) => chunks.some((chunk) => chunk.source === "notion"))).toEqual([false]);
    await expect(agentMessages(helena.page)).toHaveText(["Partners get a 10% discount. 1", `${REDONE_GENERATION} 1`]);
    for (const person of [helena, julia, bruno]) {
      await expect(person.page.getByText(FIRST_GENERATION)).toHaveCount(0);
      expect(await receivedWith(person.page, FIRST_GENERATION)).toBe(0);
    }

    // Observability of #312: the run's two generations, in one trace with its id.
    const spans = (): ReceivedSpan[] => telemetry?.spans ?? [];
    // ADR-0072: new runs use V3 for both the initial and redone generation.
    const generations = () => spans().filter((span) => span.name === "RunActivity:generateReplyV3");
    const byRun = () => Map.groupBy(generations(), (span) => span.attributes["agora.run.id"]);
    // The worker exports its spans in batches, apart from the reply's post: the first generation's batch can arrive
    // well before the second's. So this waits for every generation of both runs, step 4's one and this run's two, not
    // for the first span of each run.
    await expect.poll(() => [...byRun().values()].map((ofRun) => ofRun.length).sort((a, b) => a - b)).toEqual([1, 2]);
    // fails if: either run's generations lose their public run id.
    for (const runId of byRun().keys()) expect(runId).toMatch(/^run_/);
    const ofTheRun = [...byRun().values()].find((ofRun) => ofRun.length === 2) ?? [];
    expect(new Set(ofTheRun.map((span) => span.traceId)).size).toBe(1);
  });

  // fails if: the Owner's audit panel does not show the reply released, the one redone and the classifier's flag
  await test.step("6. in Manage → Runs, the Owner sees Released, Redone ×1 and Flagged", async () => {
    await openSidebarPage(helena.page, "Manage", "Runs");
    await expect(helena.page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();
    const rows = helena.page.getByRole("list", { name: "Runs" }).getByRole("listitem").filter({ hasText: ROOM });
    // The classifier scores a reply after it is posted, apart from the run: the page reads what it recorded.
    await expect
      .poll(async () => {
        await helena.page.reload();
        await expect(rows).toHaveCount(2);
        return (await rows.allInnerTexts()).map((text) => {
          const words = text.replace(/\s+/g, " ");
          return ["Released", "Redone ×1", "Not flagged", "Flagged"].filter((decision) =>
            new RegExp(`(^| )${decision}( |$)`).test(words),
          );
        });
      })
      .toEqual([
        ["Redone ×1", "Flagged"],
        ["Released", "Not flagged"],
      ]);
  });

  await helena.context.close();
  await julia.context.close();
  await bruno.context.close();
});

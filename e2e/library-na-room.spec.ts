import { type ReceivedSpan, startOtlpReceiver } from "@agora/telemetry/testing";
import { type Browser, type BrowserContext, expect, type Locator, type Page } from "@playwright/test";
import { changeAgentKnowledge, createAgentKnowing } from "./support/agent-knowledge.ts";
import { composer } from "./support/collaboration.ts";
import { chooseSourceRoot } from "./support/connections.ts";
import { FakeModel, type ReadChunk } from "./support/fake-model.ts";
import { changeSource } from "./support/fake-sources.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { test, watchSourceRoots } from "./support/source-diagnostics.ts";
import { stackInfo } from "./support/stack.ts";

// #261: the walkthrough of the epic "Library na Room", the six steps of #2's demo, on the real stack: the Owner and a
// person in two browser contexts; the real Core, vault and Connectors; and fakes only for what is a third party:
// Notion's and Google's OAuth, Notion's and Drive's APIs, the embedder (the Core's own) and the model provider, which
// asks for the agent's search and cites what it returned. The people and the Room come from the Library's demo data
// (`bun run demo:seed:library`); Notion's and Drive's content, from the Connectors' recorded workspaces.

const ROOM = "Handbook questions";
const COLLECTION = "Company handbook";
/** A page created in Notion during the walkthrough, under the root "Handbook" that the Owner chose to sync. */
const NEW_PAGE = {
  id: "2b6c1e00-0261-4000-8000-000000000261",
  title: "Parental leave",
  text: "Parents get 20 weeks of paid leave.",
};
const HANDBOOK_PAGE = "1a2b3c4d-0001-4000-8000-000000000001";
const PARTNER_TERMS_URL = "https://docs.google.com/document/d/1PartnerTerms000000000000doc/edit?usp=drivesdk";
/** Notion's documents under "Handbook": it, Holidays, Regional holidays, the database Tasks and its two rows. */
const NOTION_DOCUMENTS = 6;

const model = new FakeModel();
let modelUrl = "";
let worker: Service | undefined;
let telemetry: Awaited<ReturnType<typeof startOtlpReceiver>> | undefined;

test.beforeAll(async () => {
  modelUrl = await model.start();
  // The run's spans and the Core's go to the test's receiver, sent every 200 ms instead of every 5 s: the Core's, to
  // the port the stack told it (#332).
  telemetry = await startOtlpReceiver({ port: stackInfo().coreTelemetryPort });
  worker = await startRunWorker(modelUrl, {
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

/** A browser of its own for the person, signed in through the sign-in page's "Sign in as…". */
async function signedIn(browser: Browser, name: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  await watchSourceRoots(context);
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return { context, page };
}

/** Ticks a checkbox as a person does: its input is visually hidden, and what they click is what holds it. */
async function tick(checkbox: Locator) {
  await checkbox.locator("..").click();
  await expect(checkbox).toBeChecked();
}

/** Connects the source through its OAuth, which the fake approves at once, and starts syncing `root` from it. */
async function connect(page: Page, source: "Notion" | "Google Drive", root: string) {
  await openSidebarPage(page, "Library", "Connections");
  await expect(page.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  // #426: a provider not connected yet is added from Add Connection, not from a row of its own.
  await page.getByRole("button", { name: "Add Connection" }).click();
  await page
    .getByRole("dialog", { name: "Add connections" })
    .getByRole("listitem", { name: source })
    .getByRole("button")
    .click();
  const provider = source === "Notion" ? "Notion" : "Google";
  const continueToProvider = () =>
    page
      .getByRole("dialog", { name: `Connect ${source}` })
      .getByRole("button", { name: `Continue to ${provider}` })
      .click();
  await continueToProvider();
  await chooseSourceRoot(page, source, root);
}

/**
 * The state and count of documents of a Connection on Library → Connections, opened again so it reads them from the
 * server: the page follows a sync only while it runs, and a synced Connection is read again when the page is.
 */
async function connectionStatus(page: Page, source: "Notion" | "Google Drive") {
  await page.goto("/library/connections");
  const row = page.getByRole("listitem", { name: source });
  // The row comes before the reading of its sync, which brings the count.
  await expect(row).toContainText("documents");
  return (await row.innerText()).replace(/\s+/g, " ");
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });

/** The agents' messages in the conversation. */
const agentMessages = (page: Page) => conversation(page).locator('[data-actor="agent"]').getByTestId("message-text");

/** The text of the agents' messages as it reads: a citation is its number, after the passage it backs. */
const agentTexts = async (page: Page) =>
  (await agentMessages(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " "));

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

/** Opens the Room's Agents and the step that adds one (#758: a Room has the Collections its agents know). */
async function openAddAgents(page: Page) {
  const panel = page.getByRole("complementary", { name: "Room details" });
  if (!(await panel.isVisible())) await page.getByTitle("Open Room details", { exact: true }).click();
  await panel.getByRole("button", { name: "Agents", exact: true }).click();
  await panel.getByRole("button", { name: "Add agent", exact: true }).click();
  return panel.getByRole("region", { name: `Add agents to ${ROOM}` });
}

/** An agent of the walkthrough that knows only the Collection, to show the refused entry. */
const SCRIBE = { name: "Scribe", description: "Answers from the company handbook." };

/**
 * What the fake model does for one question: it asks for the agent's search with `query`, then answers with `answer`
 * citing the chunk titled `title`, or with `missing` when the search did not return it. The titles of every chunk
 * the search returned are kept in what this returns, one list per reply.
 */
function willSearch(query: string, title: string, answer: string, missing: string) {
  const read: string[][] = [];
  model.willAnswer(
    { kind: "tool_call", name: "search_library", args: { query } },
    {
      kind: "reply",
      text: (chunks: ReadChunk[]) => {
        read.push(chunks.map((chunk) => chunk.title));
        const chunk = chunks.find((each) => each.title === title);
        return chunk ? `${answer} :cite[${chunk.ref}]` : missing;
      },
    },
  );
  return read;
}

/** Waits until the agent's `count`th reply is posted and its run is over, so a second reply would already show. */
async function replied(page: Page, count: number) {
  await expect(agentMessages(page)).toHaveCount(count);
  await expect(page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
}

test("the six steps of the Library demo", async ({ browser }) => {
  const helena = await signedIn(browser, "Helena Prado");
  const julia = await signedIn(browser, "Julia Reis");
  await openSidebarPage(julia.page, "Work", ROOM);
  await expect(julia.page.getByRole("heading", { level: 1, name: ROOM })).toBeVisible();

  // fails if: the Owner cannot connect Notion or Drive through OAuth, choose what syncs, and see it synced
  await test.step("1. the Owner connects Notion and Drive by OAuth and chooses what to sync", async () => {
    await connect(helena.page, "Notion", "Handbook");
    await connect(helena.page, "Google Drive", "Partners");
    await expect
      .poll(() => connectionStatus(helena.page, "Notion"), { timeout: 60_000 })
      .toContain(`Synced ${NOTION_DOCUMENTS} documents`);
    await expect
      .poll(() => connectionStatus(helena.page, "Google Drive"), { timeout: 60_000 })
      .toContain("Synced 2 documents");
  });

  // fails if: a person without a grant sees the Collection, or the Owner cannot choose pages and folders or give one
  // person access
  await test.step("2. the Owner creates a Collection of pages and folders and gives one person access", async () => {
    await openSidebarPage(helena.page, "Library", "Collections");
    await expect(helena.page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
    await helena.page.getByRole("button", { name: "Create Collection", exact: true }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
    await helena.page.getByRole("button", { name: "Expand Notion" }).click();
    await tick(helena.page.getByRole("checkbox", { name: "Handbook" }));
    await helena.page.getByRole("button", { name: "Expand Google Drive" }).click();
    await tick(helena.page.getByRole("checkbox", { name: "Partners" }));
    await expect(helena.page.getByText("Selected · 2")).toBeVisible();
    await helena.page.getByRole("textbox", { name: "Name" }).fill(COLLECTION);
    // #931: the audience is chosen, not defaulted. Restricted is what makes Julia's missing grant below matter.
    await helena.page.getByRole("combobox", { name: "Audience" }).selectOption("Restricted");
    await helena.page.getByRole("button", { name: "Create collection" }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: COLLECTION })).toBeVisible();

    // Julia runs the Room, but has no grant yet: the Collection is not hers to give an agent.
    await openSidebarPage(julia.page, "Library", "Collections");
    await expect(julia.page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
    await expect(julia.page.getByRole("button", { name: "Company", exact: true })).toBeVisible();
    await expect(julia.page.getByRole("button", { name: COLLECTION, exact: true })).toHaveCount(0);
    await openSidebarPage(julia.page, "Work", ROOM);

    await helena.page.getByRole("button", { name: "Give access" }).click();
    const access = helena.page.getByRole("dialog", { name: `Give access to ${COLLECTION}` });
    await tick(access.getByRole("checkbox", { name: /Julia Reis/ }));
    await access.getByRole("button", { name: "Give access" }).click();
    await expect(access).toHaveCount(0);
    await expect(
      helena.page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: "Julia Reis" }),
    ).toBeVisible();
  });

  // fails if: a member of the Room without access does not keep out an agent that knows the Collection (#301, ADR-0082),
  // or the step does not name who lacks it and say what to do (#945)
  await test.step("an agent that knows the Collection is kept out while a member of the Room has no access", async () => {
    await createAgentKnowing(helena.page, SCRIBE.name, SCRIBE.description, [COLLECTION]);
    const step = await openAddAgents(julia.page);
    // An agent that brings Collections shows what it brings: it is chosen by its name.
    await step.getByText(`Brings ${COLLECTION}`, { exact: true }).click();
    const refused = step.getByRole("status", { name: `${SCRIBE.name} can't join` });
    await expect(refused).toBeVisible();
    await expect(refused).toContainText("Igor Santos");
    await expect(refused).toContainText(`Ask an Owner to give them access, then add ${SCRIBE.name}.`);
    await expect(step.getByRole("button", { name: "Add 1 agent" })).toHaveCount(0);
    await step.getByRole("button", { name: "Back" }).click();
    await expect(step).toHaveCount(0);
    await expect(conversation(julia.page).getByText(`Julia Reis added ${SCRIBE.name}`)).toHaveCount(0);

    // Igor is in the Room: the Owner gives him access too, so everyone in it reads the Collection.
    await helena.page.goto("/library/collections");
    await helena.page.getByRole("button", { name: COLLECTION, exact: true }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: COLLECTION })).toBeVisible();
    await helena.page.getByRole("button", { name: "Give access" }).click();
    const access = helena.page.getByRole("dialog", { name: `Give access to ${COLLECTION}` });
    await tick(access.getByRole("checkbox", { name: /Igor Santos/ }));
    await access.getByRole("button", { name: "Give access" }).click();
    await expect(access).toHaveCount(0);
    await expect(
      helena.page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: "Igor Santos" }),
    ).toBeVisible();
  });

  // fails if: with everyone in the Room given access, the Room's agent does not bring the Collection it now knows, or
  // the Room does not say so (ADR-0082)
  await test.step("3. Atlas learns the Collection and brings it into the Room", async () => {
    await changeAgentKnowledge(helena.page, "Atlas", { add: [COLLECTION] });
    await expect(conversation(julia.page).getByText(`Atlas brought ${COLLECTION}`)).toBeVisible();
  });

  // fails if: the reply is not the agent's one answer, without the citation of the document that has it, its passage
  // on hover and its origin on a click; or the run's model call, its search and the Core's search under it are not in
  // one trace with its id
  await test.step("4. a question gets the answer, with the citation, its passage on hover and its origin", async () => {
    const read = willSearch(
      "partner discount",
      "Partner terms",
      "Partners get a 10% discount.",
      "The Library says nothing about partners.",
    );
    await mentionAtlas(julia.page, "what discount do partners get?");
    await replied(julia.page, 1);

    expect(read).toHaveLength(1);
    expect(await agentTexts(julia.page)).toEqual(["Partners get a 10% discount. 1"]);
    const citation = agentMessages(julia.page).getByRole("link", { name: "Source 1: Partner terms, Google Drive" });
    await expect(citation).toHaveAttribute("href", PARTNER_TERMS_URL);

    await citation.hover();
    await expect(julia.page.getByRole("blockquote")).toContainText("Partners get a 10% discount.");

    // The origin opens in another tab; Google is not called: its page answers here.
    await julia.context.route("https://docs.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Partner terms</title>" }),
    );
    const opened = julia.context.waitForEvent("page");
    await citation.click();
    const origin = await opened;
    await expect(origin).toHaveURL(PARTNER_TERMS_URL);
    await origin.close();
    // The pointer leaves the citation, and its card closes: it would cover the composer of the next step.
    await julia.page.mouse.move(0, 0);
    await expect(julia.page.getByRole("blockquote")).toHaveCount(0);

    // Observability of #261: the run, its call to the model and its search, in one trace with the run's id.
    const spans = (): ReceivedSpan[] => telemetry?.spans ?? [];
    await expect.poll(() => spans().some((span) => span.name === "execute_tool search_library")).toBe(true);
    const tool = spans().find((span) => span.name === "execute_tool search_library");
    const runId = tool?.attributes["agora.run.id"];
    expect(runId).toMatch(/^run_/);
    expect(tool?.attributes["agora.tool.result_count"]).toBeGreaterThan(0);
    const ofTheRun = () => spans().filter((span) => span.attributes["agora.run.id"] === runId);
    // ADR-0072: new runs use the remote V3 generation; its export can arrive after the tool's batch.
    // fails if: generation disappears, loses the run id, or leaves the search's trace.
    await expect.poll(() => ofTheRun().map((span) => span.name)).toContain("RunActivity:generateReplyV3");
    expect(new Set(ofTheRun().map((span) => span.traceId)).size).toBe(1);
    // #332: the search in the Core, its request's span a child of the tool's, in the run's trace and with its id.
    const ofTheCore = () => spans().filter((span) => span.service === "agora-core" && span.traceId === tool?.traceId);
    await expect
      .poll(() =>
        ofTheCore()
          .map((span) => span.name)
          .sort(),
      )
      .toEqual(["POST /v1/search", "core.search"]);
    const request = ofTheCore().find((span) => span.name === "POST /v1/search");
    const search = ofTheCore().find((span) => span.name === "core.search");
    expect(request).toMatchObject({ parentSpanId: tool?.spanId, attributes: { "agora.run.id": runId } });
    expect(search).toMatchObject({ parentSpanId: request?.spanId, attributes: { "agora.run.id": runId } });
  });

  // fails if: a page created under a root that syncs is not found by the agent once the Connectors read it
  await test.step("5. a page created in a synced root is found by the agent", async () => {
    await changeSource(stackInfo().sourcesControlUrl, {
      kind: "notion_page_added",
      id: NEW_PAGE.id,
      title: NEW_PAGE.title,
      paragraphs: [NEW_PAGE.text],
      parentId: HANDBOOK_PAGE,
    });
    await expect
      .poll(() => connectionStatus(helena.page, "Notion"), { timeout: 60_000 })
      .toContain(`Synced ${NOTION_DOCUMENTS + 1} documents`);

    willSearch("parental leave", NEW_PAGE.title, NEW_PAGE.text, "The Library says nothing about parental leave.");
    await mentionAtlas(julia.page, "how long is parental leave?");
    await replied(julia.page, 2);

    // #889: the Notion logo replaces the letter; its citation still identifies the source and number.
    expect((await agentTexts(julia.page))[1]).toBe(`${NEW_PAGE.text} 1`);
    await expect(
      agentMessages(julia.page).nth(1).getByRole("link", { name: "Source 1: Parental leave, Notion" }),
    ).toBeVisible();
    const notionLogo = agentMessages(julia.page)
      .nth(1)
      .getByRole("link", { name: "Source 1: Parental leave, Notion" })
      .locator("img");
    await expect(notionLogo).toBeVisible();
    await expect(notionLogo).toHaveAttribute("src", "/assets/providers/notion.svg");
    await expect
      .poll(() =>
        notionLogo.evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0),
      )
      .toBe(true);
  });

  // fails if: a page deleted at the source still reaches the agent's search, or its citation does not say it is gone
  await test.step("6. a page deleted in Notion no longer shows in the searches", async () => {
    await changeSource(stackInfo().sourcesControlUrl, { kind: "notion_page_deleted", id: NEW_PAGE.id });
    // The reply of step 5 keeps its citation, marked as gone once the Core no longer has the page (#285): the page
    // reads the citation's state when it opens. The Connection stops counting the page before that, when the sweep
    // decides to take it out of the Core, so the count alone would let the question below race the removal.
    const gone = agentMessages(julia.page)
      .nth(1)
      .getByRole("button", { name: "Source 1: Parental leave, Notion, deleted in Notion" });
    await expect
      .poll(
        async () => {
          await julia.page.reload();
          await expect(agentMessages(julia.page)).toHaveCount(2);
          return gone.isVisible();
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    expect(await connectionStatus(helena.page, "Notion")).toContain(`Synced ${NOTION_DOCUMENTS} documents`);

    const read = willSearch(
      "parental leave",
      NEW_PAGE.title,
      NEW_PAGE.text,
      "The Library says nothing about parental leave.",
    );
    await mentionAtlas(julia.page, "and parental leave, again?");
    await replied(julia.page, 3);

    expect(read).toHaveLength(1);
    expect(read[0]).not.toContain(NEW_PAGE.title);
    expect((await agentTexts(julia.page))[2]).toBe("The Library says nothing about parental leave.");
  });

  await helena.context.close();
  await julia.context.close();
});

// Where a dialog sits once its opening animation ended: a box measured midway is the zoom's, not the layout's.
const settledBox = (dialog: Locator) =>
  dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const { top, height, width } = element.getBoundingClientRect();
    return { top: Math.round(top), height: Math.round(height), width: Math.round(width) };
  });

// fails if: Add tool sits where the approved screens do not put it at 1440 × 900 (#623: the catalog from y 40, not
// centered, so its search does not move as its list filters; #708: as wide as Dust's Add tools, with the server
// configured in a dialog over it), or the setup of the operations moves from y 40
test("Add tool sits where the approved screens put it, at 1440 × 900, in each step", async ({ browser }, testInfo) => {
  const helena = await signedIn(browser, "Helena Prado");
  await helena.page.setViewportSize({ width: 1440, height: 900 });
  await openSidebarPage(helena.page, "Library", "Tools");
  await expect(helena.page.getByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  await helena.page.getByRole("button", { name: "Add tool" }).first().click();

  // #892 removes Canva until its redirect is approved. The other eight servers keep their order.
  // #708, #717: y 40, 760 wide, min(85vh, 760px) high, independent of search results. #1310: a dialog reads the
  // interface role, 12.5 % larger: y 45, 855 wide, min(85vh, 855px) high.
  const add = helena.page.getByRole("dialog", { name: "Add tools" });
  await expect(add.getByRole("listitem")).toHaveCount(8);
  expect(
    await add.getByRole("listitem").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
  ).toEqual(["Linear", "GitHub", "Notion", "Atlassian", "Asana", "GitLab", "Intercom", "Supabase"]);
  const catalog = await settledBox(add);
  expect(catalog).toEqual({ top: 45, width: 855, height: 765 });
  await add.screenshot({ path: testInfo.outputPath("add-tools-8.png") });
  const search = add.getByRole("searchbox", { name: "Search tools" });
  for (const [query, shown] of [
    ["linear", 1],
    ["zzz", 0],
  ] as const) {
    await search.fill(query);
    await expect(add.getByRole("listitem")).toHaveCount(shown);
    expect(await settledBox(add)).toEqual(catalog);
    await add.screenshot({ path: testInfo.outputPath(`add-tools-${shown}.png`) });
  }
  await search.fill("");

  // Add MCP server, with a token, over the catalog (#708). The fake Linear of the stack is a custom server: the
  // catalog's Linear signs in only with an app registered.
  await add.getByRole("button", { name: "Add MCP server", exact: true }).click();
  const configure = helena.page.getByRole("dialog", { name: "Add MCP server" });
  await configure.getByRole("button", { name: "Use a token instead", exact: true }).click();
  await configure.getByRole("textbox", { name: "Name", exact: true }).fill("Linear");
  await configure.getByRole("textbox", { name: "Address", exact: true }).fill(stackInfo().toolServer.url);
  await configure.getByRole("textbox", { name: "Token", exact: true }).fill(stackInfo().toolServer.token);
  await configure.getByRole("textbox", { name: "Account", exact: true }).fill("agora-bot@acme.com");
  await configure.getByRole("button", { name: "Set up connection" }).click();

  // Add tool · Operations: from y 40, 45 in the interface role (#1310).
  const setUp = helena.page.getByRole("dialog", { name: "Set up Linear" });
  await expect(setUp).toBeVisible();
  expect((await settledBox(setUp)).top).toBe(45);

  await setUp.getByRole("button", { name: "Cancel" }).click();
  await expect(setUp).toBeHidden();
  await helena.context.close();
});

// fails if: Add Connection's catalog does not sit and measure as Add tools does at 1440 × 900, the same catalog dialog
// (#738). Its Connect over it, and Back, are the screen tests' (the demo before connected the providers here).
test("Add connections sits and measures as Add tools", async ({ browser }, testInfo) => {
  const helena = await signedIn(browser, "Helena Prado");
  await helena.page.setViewportSize({ width: 1440, height: 900 });
  await openSidebarPage(helena.page, "Library", "Connections");
  await expect(helena.page.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();
  await helena.page.getByRole("button", { name: "Add Connection" }).click();

  const add = helena.page.getByRole("dialog", { name: "Add connections" });
  await expect(add.getByRole("listitem")).toHaveCount(3);
  expect(await settledBox(add)).toEqual({ top: 45, width: 855, height: 765 });
  await add.screenshot({ path: testInfo.outputPath("add-connections.png") });
  await helena.context.close();
});

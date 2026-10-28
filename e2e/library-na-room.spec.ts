import { type ReceivedSpan, startOtlpReceiver } from "@agora/telemetry/testing";
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { withPausedConnectors } from "./support/connectors.ts";
import { FakeModel, type ReadChunk } from "./support/fake-model.ts";
import { changeSource } from "./support/fake-sources.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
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
  await page.getByRole("listitem", { name: source }).getByRole("button", { name: "Connect" }).click();
  const provider = source === "Notion" ? "Notion" : "Google";
  const continueToProvider = () =>
    page
      .getByRole("dialog", { name: `Connect ${source}` })
      .getByRole("button", { name: `Continue to ${provider}` })
      .click();
  if (source === "Notion") {
    // With no Files Connection the API answers its list locally; a real upload makes this return read the Connectors.
    const uploaded = await page.request.post("/api/library/files", {
      headers: { origin: stackInfo().webUrl },
      multipart: { file: { name: "connection-probe.md", mimeType: "text/markdown", buffer: Buffer.from("# Probe") } },
    });
    expect(uploaded.status()).toBe(202);
    const file = await uploaded.json();
    try {
      await withPausedConnectors(async () => {
        await continueToProvider();
        // fails if: a stalled file listing prevents the OAuth return from ever showing the roots or offering recovery
        await expect(page.getByRole("alert")).toContainText(
          "Agora couldn't connect. Check your connection and try again.",
        );
        await expect(page.getByRole("dialog", { name: "Choose what to sync from Notion" })).toHaveCount(0);
        const connections = page
          .getByRole("heading", { level: 1, name: "Connections", exact: true })
          .locator("..")
          .locator("..");
        await expect(connections.getByRole("button", { name: "Try again" })).toBeVisible();
      });
    } finally {
      const removed = await page.request.delete(`/api/library/files/${file.id}`, {
        headers: { origin: stackInfo().webUrl },
      });
      expect(removed.status()).toBe(204);
    }
    await page.getByRole("button", { name: "Try again" }).click();
  } else await continueToProvider();
  const choose = page.getByRole("dialog", { name: `Choose what to sync from ${source}` });
  await tick(choose.getByRole("checkbox", { name: root }));
  await choose.getByRole("button", { name: "Start syncing" }).click();
  await expect(choose).toHaveCount(0);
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
  const box = page.getByRole("textbox", { name: "Message" });
  await box.pressSequentially("@Atl");
  await page
    .getByRole("listbox", { name: "Mention" })
    .getByRole("option", { name: /^Atlas/ })
    .click();
  await box.pressSequentially(` ${request}`);
  await box.press("Enter");
  await expect(conversation(page).getByTestId("message-text").filter({ hasText: request })).toHaveCount(1);
}

/** Opens the Room's Collections and the dialog that adds one. */
async function openAddCollections(page: Page) {
  const panel = page.getByRole("complementary", { name: "Collections" });
  if (!(await panel.isVisible())) await page.getByRole("button", { name: "Collections" }).click();
  await panel.getByRole("button", { name: "Add collection" }).click();
  return page.getByRole("dialog", { name: `Add Collections to ${ROOM}` });
}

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

  // fails if: a person without a grant sees the Collection to link, or the Owner cannot choose pages and folders or
  // give one person access
  await test.step("2. the Owner creates a Collection of pages and folders and gives one person access", async () => {
    await openSidebarPage(helena.page, "Library", "Collections");
    await expect(helena.page.getByRole("heading", { level: 1, name: "Collections" })).toBeVisible();
    await helena.page.getByRole("button", { name: "New collection" }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: "New collection" })).toBeVisible();
    await helena.page.getByRole("button", { name: "Expand Notion" }).click();
    await tick(helena.page.getByRole("checkbox", { name: "Handbook" }));
    await helena.page.getByRole("button", { name: "Expand Google Drive" }).click();
    await tick(helena.page.getByRole("checkbox", { name: "Partners" }));
    await expect(helena.page.getByText("Selected · 2")).toBeVisible();
    await helena.page.getByRole("textbox", { name: "Name" }).fill(COLLECTION);
    await helena.page.getByRole("button", { name: "Create collection" }).click();
    await expect(helena.page.getByRole("heading", { level: 1, name: COLLECTION })).toBeVisible();

    // Julia runs the Room, but has no grant yet: the Collection is not hers to add.
    const dialog = await openAddCollections(julia.page);
    await expect(dialog.getByText("You don't have access to any Collection")).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: new RegExp(COLLECTION) })).toHaveCount(0);
    await julia.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await helena.page.getByRole("button", { name: "Give access" }).click();
    const access = helena.page.getByRole("dialog", { name: `Give access to ${COLLECTION}` });
    await tick(access.getByRole("checkbox", { name: /Julia Reis/ }));
    await access.getByRole("button", { name: "Give access" }).click();
    await expect(access).toHaveCount(0);
    await expect(
      helena.page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: "Julia Reis" }),
    ).toBeVisible();
  });

  // fails if: a member of the Room without access does not stop the link (#301), or the refusal does not name who lacks
  // it and say what to do, as collections.pen's Add refused (#309)
  await test.step("the link is refused while a member of the Room has no access", async () => {
    const dialog = await openAddCollections(julia.page);
    await tick(dialog.getByRole("checkbox", { name: new RegExp(COLLECTION) }));
    await dialog.getByRole("button", { name: "Add 1 Collection" }).click();
    const refused = julia.page.getByRole("dialog", { name: `Can't add ${COLLECTION}` });
    await expect(refused).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(
      refused.getByText(
        `Everyone in ${ROOM} needs access to a Collection before agents here can search it. 1 member doesn't have access to ${COLLECTION}.`,
      ),
    ).toBeVisible();
    await expect(refused.getByRole("listitem")).toHaveText(["ISIgor Santos"]);
    await refused.getByRole("button", { name: "Close" }).first().click();
    await expect(refused).toHaveCount(0);
    await expect(conversation(julia.page).getByText(`Julia Reis added the Collection ${COLLECTION}`)).toHaveCount(0);

    // Igor is in the Room: the Owner gives him access too, so everyone in it reads the Collection.
    await helena.page.getByRole("button", { name: "Give access" }).click();
    const access = helena.page.getByRole("dialog", { name: `Give access to ${COLLECTION}` });
    await tick(access.getByRole("checkbox", { name: /Igor Santos/ }));
    await access.getByRole("button", { name: "Give access" }).click();
    await expect(access).toHaveCount(0);
    await expect(
      helena.page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: "Igor Santos" }),
    ).toBeVisible();
  });

  // fails if: the admin of the Room, with everyone in it given access, cannot link the Collection, or the Room does
  // not say so
  await test.step("3. the admin of the Room links the Collection to it", async () => {
    const dialog = await openAddCollections(julia.page);
    await tick(dialog.getByRole("checkbox", { name: new RegExp(COLLECTION) }));
    await dialog.getByRole("button", { name: "Add 1 Collection" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(conversation(julia.page).getByText(`Julia Reis added the Collection ${COLLECTION}`)).toBeVisible();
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

    // A citation of Notion reads with Notion's mark, "N", before its number.
    expect((await agentTexts(julia.page))[1]).toBe(`${NEW_PAGE.text} N 1`);
    await expect(
      agentMessages(julia.page).nth(1).getByRole("link", { name: "Source 1: Parental leave, Notion" }),
    ).toBeVisible();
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
    const { top, height } = element.getBoundingClientRect();
    return { top: Math.round(top), height: Math.round(height) };
  });

// fails if: Add tool sits where the approved screens of design/379-tools do not put it at 1440 × 900 (centered, or
// taller from the spacing of its fields), in either step
test("Add tool sits where the approved screens put it, at 1440 × 900, in both steps", async ({ browser }) => {
  const helena = await signedIn(browser, "Helena Prado");
  await helena.page.setViewportSize({ width: 1440, height: 900 });
  await openSidebarPage(helena.page, "Library", "Tools");
  await expect(helena.page.getByRole("heading", { level: 1, name: "Tools" })).toBeVisible();
  await helena.page.getByRole("button", { name: "Add tool" }).first().click();

  // Add tool · Linear: y 88 to 745.
  const add = helena.page.getByRole("dialog", { name: "Add tool" });
  await add.getByRole("textbox", { name: "API key", exact: true }).fill(stackInfo().toolServer.token);
  await add.getByRole("textbox", { name: "Account", exact: true }).fill("agora-bot@acme.com");
  const linear = await settledBox(add);
  expect(linear.top).toBe(88);
  expect(Math.abs(linear.height - 657)).toBeLessThanOrEqual(2);

  // Add tool · Other MCP server: from y 40, as it is taller.
  await add.getByText("Other MCP server", { exact: true }).click();
  await expect(add.getByRole("radio", { name: /^Other MCP server/ })).toBeChecked();
  expect((await settledBox(add)).top).toBe(40);

  // Add tool · Operations: from y 40.
  await add.getByRole("textbox", { name: "Name", exact: true }).fill("Linear");
  await add.getByRole("textbox", { name: "Address", exact: true }).fill(stackInfo().toolServer.url);
  await add.getByRole("button", { name: "Connect" }).click();
  const setUp = helena.page.getByRole("dialog", { name: "Set up Linear" });
  await expect(setUp).toBeVisible();
  expect((await settledBox(setUp)).top).toBe(40);

  await setUp.getByRole("button", { name: "Cancel" }).click();
  await expect(setUp).toBeHidden();
  await helena.context.close();
});

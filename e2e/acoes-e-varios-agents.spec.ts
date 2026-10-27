import { readFile } from "node:fs/promises";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import { expect, type Page } from "@playwright/test";
import {
  api,
  bodyOf,
  composer,
  conversation,
  gate,
  messages,
  type Person,
  test,
  tick,
} from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { stackInfo } from "./support/stack.ts";

// #393: the six steps of #394, with the real stack and third parties faked only at the network edge.

const CANARY = "canary-393-stopped-reply";
const TITLE = "Repair the checkout handoff";
const model = new FakeModel();
let worker: Service | undefined;
let telemetry: Awaited<ReturnType<typeof startOtlpReceiver>>;
const holds: Array<() => void> = [];

type Notices = {
  ready: number;
  attention: Array<{ roomId: string; kind: string; keys: string[] }>;
  mentioned: string[];
  leaks: number;
};
declare global {
  interface Window {
    actionsNotices: Notices;
  }
}

/** Watches the real SSE transport without replacing any response, keeping only notice metadata and a canary count. */
function recordNotices() {
  window.actionsNotices = { ready: 0, attention: [], mentioned: [], leaks: 0 };
  const NativeSource = window.EventSource;
  window.EventSource = class extends NativeSource {
    constructor(url: string | URL, options?: EventSourceInit) {
      super(url, options);
      super.addEventListener("ready", () => window.actionsNotices.ready++);
      super.addEventListener("room.attention", (event) => {
        const notice = JSON.parse(event.data);
        window.actionsNotices.attention.push({
          roomId: notice.roomId,
          kind: notice.kind,
          keys: Object.keys(notice).sort(),
        });
      });
      super.addEventListener("room.mentioned", (event) =>
        window.actionsNotices.mentioned.push(JSON.parse(event.data).roomId),
      );
      super.addEventListener("room.event", (event) => {
        if (event.data.includes("canary-393-stopped-reply")) window.actionsNotices.leaks++;
      });
    }
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await nativeFetch(...args);
    void response
      .clone()
      .text()
      .then((body) => {
        if (body.includes("canary-393-stopped-reply")) window.actionsNotices.leaks++;
      });
    return response;
  };
}

test.beforeAll(async () => {
  telemetry = await startOtlpReceiver();
  worker = await startRunWorker(await model.start(), {
    APPROVAL_TTL_MS: "60000",
    OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
    OTEL_SERVICE_NAME: "agora-run-worker",
    OTEL_BSP_SCHEDULE_DELAY: "200",
  });
});

test.afterAll(async () => {
  for (const open of holds.splice(0)) open();
  try {
    if (worker) await stopRunWorker(worker);
  } finally {
    await model.stop();
    await telemetry?.close();
  }
});

function held() {
  const hold = gate();
  holds.push(hold.open);
  return hold;
}

const replies = (page: Page) => conversation(page).locator('[data-actor="agent"]').getByTestId("message-text");
const cards = (page: Page) => page.getByRole("article", { name: "Atlas approval request", exact: true });
const roomLink = (page: Page, path: string) => page.getByRole("list", { name: "Rooms" }).locator(`a[href="${path}"]`);

async function compose(page: Page, names: string[], text: string) {
  for (const name of names) {
    await composer(page).pressSequentially(`@${name}`);
    await page
      .getByRole("listbox", { name: "Mention" })
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await composer(page).pressSequentially(" ");
  }
  await composer(page).pressSequentially(text);
}

async function mention(page: Page, names: string[], text: string) {
  await compose(page, names, text);
  await composer(page).press("Enter");
  await expect(messages(page).filter({ hasText: text })).toHaveCount(1);
}

async function events(person: Person, path: string) {
  const response = await bodyOf<{
    events: Array<{
      type: string;
      seq: number;
      author: { type: string; id: string };
      payload: { runId?: string; approvalId?: string; status?: string; triggerSeq?: number; text?: string };
    }>;
  }>(await api(person, "GET", `${path}/events`), 200);
  return response.events;
}

/** Reads only the provider's actual tool results; the fake never stores or prints the conversation. */
function outputsOf(body: unknown): string[] {
  const input = typeof body === "object" && body !== null && "input" in body ? body.input : undefined;
  if (!Array.isArray(input)) return [];
  return input.flatMap((item: unknown) =>
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    item.type === "function_call_output" &&
    "output" in item &&
    typeof item.output === "string"
      ? [item.output]
      : [],
  );
}

async function creations() {
  const response = await fetch(stackInfo().toolServer.callsUrl);
  expect(response.status).toBe(200);
  const calls: Array<{ operation: string; args: Record<string, unknown> }> = await response.json();
  return calls.filter((call) => call.operation === "create_issue");
}

async function elsewhere(person: Person) {
  const room = await bodyOf<{ id: string }>(
    await api(person, "POST", "/rooms", { name: `Elsewhere ${crypto.randomUUID()}` }),
    201,
  );
  await person.page.goto(`/rooms/${room.id}`);
  await expect(composer(person.page)).toBeVisible();
}

test("the six steps of the actions and several agents demo", async ({ signIn }) => {
  const owner = await signIn("Helena Prado", (context) => context.addInitScript(recordNotices));

  // fails if: the Owner cannot connect Linear for the Room's Collection and give its Tool to the agent.
  await test.step("1. the Owner connects Linear for Delivery and assigns it to Atlas", async () => {
    const page = owner.page;
    await page.goto("/library/tools");
    await page.getByRole("button", { name: "Add tool", exact: true }).first().click();
    const add = page.getByRole("dialog", { name: "Add tool", exact: true });
    await add.getByText("Other MCP server", { exact: true }).click();
    await add.getByRole("textbox", { name: "Name", exact: true }).fill("Linear");
    await add.getByRole("textbox", { name: "Address", exact: true }).fill(stackInfo().toolServer.url);
    await add.getByRole("textbox", { name: "Token", exact: true }).fill(stackInfo().toolServer.token);
    await add.getByRole("textbox", { name: "Account", exact: true }).fill("agora-bot@northwind.test");
    await add.getByRole("button", { name: "Connect", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Set up Linear", exact: true });
    await expect(setup.getByRole("listitem")).toHaveCount(3);
    await setup.getByRole("button", { name: "Audience: Workspace", exact: true }).click();
    await expect(page.getByRole("menuitemradio", { name: "Delivery", exact: true })).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Delivery", exact: true }).click();
    for (const operation of ["list_issues", "get_issue"]) {
      await setup.getByRole("listitem", { name: operation, exact: true }).getByText("Read", { exact: true }).click();
    }
    await expect(
      setup.getByRole("listitem", { name: "create_issue", exact: true }).getByRole("radio", { name: "Needs approval" }),
    ).toBeChecked();
    await setup.getByRole("button", { name: "Add tool", exact: true }).click();
    await expect(setup).toHaveCount(0);
    await page.goto("/library/agents");
    await page
      .getByRole("listitem", { name: "Atlas", exact: true })
      .getByRole("button", { name: "Actions for Atlas" })
      .click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit agent", exact: true });
    await tick(edit.getByRole("checkbox", { name: /Linear/ }));
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(edit).toHaveCount(0);
  });

  const ana = await signIn("Ana Souza", (context) => context.addInitScript(recordNotices));
  const bruno = await signIn("Bruno Martins", (context) => context.addInitScript(recordNotices));
  const { rooms } = await bodyOf<{ rooms: Array<{ id: string; name: string }> }>(await api(ana, "GET", "/rooms"), 200);
  const room = rooms.find((each) => each.name === "Action desk");
  expect(room).toBeDefined();
  const path = `/rooms/${room?.id}`;
  await Promise.all([ana.page.goto(path), owner.page.goto(path), elsewhere(bruno)]);
  for (const person of [ana, bruno, owner])
    await expect.poll(() => person.page.evaluate(() => window.actionsNotices.ready)).toBeGreaterThan(0);

  // fails if: writes run without approval, arguments differ, a repeated decision creates twice, or approval/completion
  // notices fail to reach the active member and requester while they are in another Room.
  await test.step("2. Ana requests an issue, Bruno approves the exact arguments, and Linear creates it once", async () => {
    const finish = held();
    let resumedWithResult = false;
    model.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: TITLE, team: "ENG" } },
      (body) => {
        resumedWithResult = outputsOf(body).some((text) => text.includes('"id":"ENG-2"'));
        return {
          kind: "reply",
          text: resumedWithResult ? "Created ENG-2 in Linear." : "Missing Linear result.",
          after: finish.opened,
        };
      },
    );
    await mention(ana.page, ["Atlas"], "Create the checkout handoff issue in ENG.");
    await expect(cards(ana.page)).toHaveAttribute("data-state", "pending");
    await expect(roomLink(bruno.page, path)).toContainText("Approval needed");
    expect(await bruno.page.evaluate(() => window.actionsNotices.attention)).toEqual([
      { roomId: room?.id, kind: "approvals", keys: ["kind", "roomId"] },
    ]);
    await expect(cards(owner.page)).toHaveAttribute("data-state", "pending");
    await expect(cards(owner.page).getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    expect(await creations()).toEqual([]);
    await bruno.page.goto(path);
    for (const person of [ana, bruno, owner]) {
      const card = cards(person.page);
      await expect(card).toContainText("Asked by Ana Souza");
      await expect(card).toContainText("as agora-bot@northwind.test");
      await expect(card.locator("dt")).toHaveText(["title", "team"]);
      await expect(card.locator("dd")).toHaveText([TITLE, "ENG"]);
    }
    const request = (await events(ana, path)).find((event) => event.type === "approval.requested");
    expect(request?.type).toBe("approval.requested");
    if (request?.type !== "approval.requested") throw new Error("The approval request is missing");
    const decisionUrl = `${path}/approvals/${request.payload.approvalId}/decision`;
    await elsewhere(ana);
    const sent = bruno.page.waitForRequest(
      (request) => request.url().endsWith(`${decisionUrl}`) && request.method() === "POST",
    );
    await cards(bruno.page).getByRole("button", { name: "Approve", exact: true }).dblclick();
    const decision = await sent;
    await expect(cards(bruno.page)).toHaveAttribute("data-state", "done");
    await expect(cards(owner.page)).toHaveAttribute("data-state", "done");
    await expect(cards(bruno.page)).toContainText("Approved by Bruno Martins");
    const retry = await api(bruno, "POST", decisionUrl, decision.postDataJSON());
    expect(retry.status()).toBe(204);
    await expect.poll(() => resumedWithResult).toBe(true);
    expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
    await expect(roomLink(ana.page, path)).not.toContainText("Approval needed");
    finish.open();
    await expect(roomLink(ana.page, path)).toContainText(", mentioned");
    expect(await ana.page.evaluate(() => window.actionsNotices.mentioned)).toEqual([room?.id]);
    expect(await owner.page.evaluate(() => window.actionsNotices.attention)).toEqual([]);
    await ana.page.goto(path);
    for (const person of [ana, bruno, owner])
      await expect(replies(person.page)).toHaveText(["Created ENG-2 in Linear."]);
    const log = await events(ana, path);
    expect(log.filter((event) => event.type === "approval.approved")).toHaveLength(1);
    expect(log.filter((event) => event.type === "action.finished")).toHaveLength(1);
    const states = log.flatMap((event) =>
      event.type === "run.state_changed" && event.payload.runId === request.payload.runId ? [event.payload.status] : [],
    );
    expect(states).toEqual(["queued", "working", "awaiting_approval", "working", "done"]);
    expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
    const privateText = [TITLE, CANARY];
    const logs = `${await readFile(stackInfo().apiLogFile, "utf8")}\n${worker?.output()}`;
    for (const text of privateText) expect(logs.includes(text)).toBe(false);
  });
});

import { readFile } from "node:fs/promises";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import { expect, type Page } from "@playwright/test";
import { RoomEventsResponse } from "../packages/contracts/src/index.ts";
import {
  api,
  bodyOf,
  composer,
  conversation,
  gate,
  messages,
  type Person,
  send,
  test,
  tick,
} from "./support/collaboration.ts";
import { FakeModel, type FakeModelAnswer } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { stackInfo } from "./support/stack.ts";

// #393: the six steps of #394, with the real stack and third parties faked only at the network edge. Its name sorts
// after the Library journeys: the Tool given to Atlas here must not change their starting agent configuration.

const CANARY = "canary-393-stopped-reply";
const TITLE = "Repair the checkout handoff";
const model = new FakeModel();
let worker: Service | undefined;
let modelUrl = "";
let telemetry: Awaited<ReturnType<typeof startOtlpReceiver>>;
const holds: Array<() => void> = [];
const workerLogs: string[] = [];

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
  modelUrl = await model.start();
  await restartWorker("60000");
});

async function restartWorker(ttl: string) {
  if (worker) {
    await stopRunWorker(worker);
    worker = undefined;
  }
  worker = await startRunWorker(modelUrl, {
    APPROVAL_TTL_MS: ttl,
    OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
    OTEL_SERVICE_NAME: "agora-run-worker",
    OTEL_BSP_SCHEDULE_DELAY: "200",
  });
  // Service.output keeps only a tail. Keep every line from readiness onward for the final privacy check.
  workerLogs.push(worker.output());
  const keep = (chunk: Buffer) => workerLogs.push(chunk.toString("utf8"));
  worker.process.stdout?.on("data", keep);
  worker.process.stderr?.on("data", keep);
}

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
const requestArticle = (page: Page, text: string) =>
  conversation(page)
    .locator("article[data-seq]")
    .filter({ has: page.getByTestId("message-text").filter({ hasText: text }) });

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
  const response = await api(person, "GET", `${path}/events`);
  expect(response.status()).toBe(200);
  return RoomEventsResponse.parse(await response.json()).events;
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
    const stored = await bodyOf<{
      tools: Array<{
        name: string;
        audience: { name: string } | null;
        operations: Array<{ name: string; access: string }>;
      }>;
    }>(await api(owner, "GET", "/library/tools"), 200);
    expect(
      stored.tools.map(({ name, audience, operations }) => ({
        name,
        audience: audience?.name,
        operations: operations
          .map(({ name, access }) => ({ name, access }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      })),
    ).toEqual([
      {
        name: "Linear",
        audience: "Delivery",
        operations: [
          { name: "create_issue", access: "write" },
          { name: "get_issue", access: "read" },
          { name: "list_issues", access: "read" },
        ],
      },
    ]);
    const agents = await bodyOf<{ agents: Array<{ name: string; tools: Array<{ name: string }> }> }>(
      await api(owner, "GET", "/agents"),
      200,
    );
    expect(agents.agents.find((agent) => agent.name === "Atlas")?.tools.map((tool) => tool.name)).toEqual(["Linear"]);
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
      await expect
        .poll(() =>
          card
            .locator("dt")
            .evaluateAll((terms) =>
              Object.fromEntries(terms.map((term) => [term.textContent, term.nextElementSibling?.textContent])),
            ),
        )
        .toEqual({ title: TITLE, team: "ENG" });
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
    await expect
      .poll(() => telemetry.spans.filter((span) => span.name === "RunActivity:generateReplyV2").length)
      .toBe(2);
    const generation = telemetry.spans.find(
      (span) => span.name === "chat gpt-5-mini" && span.attributes["agora.run.id"] === request.payload.runId,
    );
    expect(generation).toBeDefined();
    for (const [name, count] of [
      ["RunActivity:generateReplyV2", 2],
      ["RunActivity:requestApproval", 1],
      ["RunActivity:resumeAfterDecision", 1],
      ["RunActivity:executeAction", 1],
    ] as const) {
      await expect
        .poll(() => telemetry.spans.filter((span) => span.traceId === generation?.traceId && span.name === name).length)
        .toBe(count);
    }
    expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
    const privateText = [TITLE, CANARY];
    const logs = `${await readFile(stackInfo().apiLogFile, "utf8")}\n${worker?.output()}`;
    for (const text of privateText) expect(logs.includes(text)).toBe(false);
  });

  // fails if: an undecided request never expires, runs its action, or the model continues without learning the expiry.
  await test.step("3. an undecided request expires and the Room shows Expired without creating an issue", async () => {
    await restartWorker("3000");
    let learnedExpiry = false;
    model.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Expired action must not run", team: "ENG" } },
      (body) => {
        learnedExpiry = outputsOf(body).some((text) => text.includes("Nobody decided on this action in time"));
        return {
          kind: "reply",
          text: learnedExpiry ? "The request expired; no issue was created." : "Missing expiry result.",
        };
      },
    );
    await mention(ana.page, ["Atlas"], "Ask for an issue and leave its approval undecided.");
    for (const person of [ana, bruno, owner]) {
      await expect(cards(person.page).nth(1)).toHaveAttribute("data-state", "expired");
      await expect(cards(person.page).nth(1).getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
      await expect(replies(person.page).last()).toHaveText("The request expired; no issue was created.");
    }
    for (const person of [ana, bruno]) await expect(roomLink(person.page, path)).not.toContainText("Approval needed");
    await expect(roomLink(owner.page, path)).toHaveCount(0);
    expect(learnedExpiry).toBe(true);
    expect((await events(ana, path)).filter((event) => event.type === "approval.expired")).toHaveLength(1);
    expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
    await restartWorker("60000");
  });

  // fails if: the activity board omits the earlier run, wait_for_run does not wait, or Redator invents the number
  // instead of reading the actual reply returned by that Tool.
  await test.step("4. Analista and Redator start together, Redator waits and uses Analista's number", async () => {
    const analyst = held();
    const before = model.received;
    let waitedFor = "";
    const reported: string[] = [];
    const choose = (body: unknown): FakeModelAnswer => {
      const request = JSON.stringify(body);
      if (request.includes("You are Analista."))
        return { kind: "reply", text: "The verified number is 731.", after: analyst.opened };
      waitedFor = /\b(run_[0-9a-f-]+): Analista,/.exec(request)?.[1] ?? "";
      return { kind: "tool_call", name: "wait_for_run", args: { run: waitedFor } };
    };
    model.willAnswer(choose, choose, (body) => {
      const result = outputsOf(body).find((text) => text.includes('<run_reply source="room"')) ?? "";
      const number = /The verified number is (\d+)\./.exec(result)?.[1];
      if (number) reported.push(number);
      return { kind: "reply", text: number ? `Summary: ${number} verified handoffs.` : "Missing Analista's result." };
    });
    const request = "Compute the handoffs and summarize the verified number.";
    await mention(ana.page, ["Analista", "Redator"], request);
    for (const person of [ana, bruno, owner]) {
      await expect(requestArticle(person.page, request)).toContainText("Waiting for @Analista");
      await expect(person.page.getByRole("status", { name: "Agents working" })).toContainText("Analista");
      await expect(person.page.getByRole("status", { name: "Agents working" })).toContainText("Redator");
      await expect(replies(person.page)).toHaveCount(2);
    }
    expect(waitedFor).toMatch(/^run_/);
    expect(model.received).toBe(before + 2);
    analyst.open();
    for (const person of [ana, bruno, owner]) {
      await expect(replies(person.page)).toHaveText([
        "Created ENG-2 in Linear.",
        "The request expired; no issue was created.",
        "The verified number is 731.",
        "Summary: 731 verified handoffs.",
      ]);
      await expect(person.page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
    }
    expect(reported).toEqual(["731"]);
    expect(model.received).toBe(before + 3);
  });

  // fails if: two requests to Atlas overlap or get lost, Queued never becomes Working, or a reply points to
  // the other person's request.
  await test.step("5. Ana and Bruno request Atlas together and the queued request starts after the first ends", async () => {
    const first = held();
    const second = held();
    const before = model.received;
    const answered: string[] = [];
    const answer =
      (after: Promise<void>) =>
      (body: unknown): FakeModelAnswer => {
        const request = JSON.stringify(body);
        const who =
          request.lastIndexOf("Ana's queue request.") > request.lastIndexOf("Bruno's queue request.") ? "Ana" : "Bruno";
        answered.push(who);
        return { kind: "reply", text: `Scheduled answer for ${who}.`, after };
      };
    model.willAnswer(answer(first.opened), answer(second.opened));
    await Promise.all([
      compose(ana.page, ["Atlas"], "Ana's queue request."),
      compose(bruno.page, ["Atlas"], "Bruno's queue request."),
    ]);
    await Promise.all([composer(ana.page).press("Enter"), composer(bruno.page).press("Enter")]);
    const requests = (page: Page) =>
      conversation(page)
        .locator("article[data-seq]")
        .filter({ has: page.getByTestId("message-text").filter({ hasText: /(?:Ana|Bruno)'s queue request\./ }) });
    for (const person of [ana, bruno, owner]) {
      await expect(requests(person.page)).toHaveCount(2);
      await expect(requests(person.page).getByText("Queued", { exact: true })).toHaveCount(1);
      await expect(requests(person.page).getByText("Working", { exact: true })).toHaveCount(1);
      await expect(replies(person.page)).toHaveCount(4);
    }
    expect(model.received).toBe(before + 1);
    first.open();
    await model.requestArrived(before + 2);
    for (const person of [ana, bruno, owner]) {
      await expect(replies(person.page)).toHaveCount(5);
      await expect(requests(person.page).getByText("Queued", { exact: true })).toHaveCount(0);
      await expect(requests(person.page).getByText("Working", { exact: true })).toHaveCount(1);
    }
    second.open();
    for (const person of [ana, bruno, owner]) {
      await expect(replies(person.page)).toHaveCount(6);
      expect((await replies(person.page).allTextContents()).slice(-2).sort()).toEqual([
        "Scheduled answer for Ana.",
        "Scheduled answer for Bruno.",
      ]);
      for (const [name, full] of [
        ["Ana", "Ana Souza"],
        ["Bruno", "Bruno Martins"],
      ] as const) {
        const reply = conversation(person.page)
          .locator('[data-actor="agent"]')
          .filter({
            has: person.page.getByTestId("message-text").filter({ hasText: `Scheduled answer for ${name}.` }),
          });
        await expect(reply.getByRole("button", { name: new RegExp(`^Go to the request of ${full}:`) })).toHaveCount(1);
      }
      await expect(person.page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
    }
    expect(answered.sort()).toEqual(["Ana", "Bruno"]);
    expect(model.received).toBe(before + 2);
  });

  // fails if: a member cannot stop someone else's run, its executed action is lost from the record, or any generated
  // text of the stopped answer reaches either browser, a later history read, the Room log or telemetry.
  await test.step("6. Bruno stops Atlas after its action and no text of the held answer reaches the Room", async () => {
    const draft = held();
    const before = model.received;
    const streamedBefore = model.streamed;
    const abandonedBefore = model.abandoned;
    let continuedFromAction = false;
    model.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Record the completed handoff", team: "ENG" } },
      (body) => {
        continuedFromAction = outputsOf(body).some((text) => text.includes('"id":"ENG-2"'));
        return { kind: "reply", text: CANARY, after: draft.opened, streamBeforeHold: true };
      },
    );
    const request = "Create an issue, then keep drafting until stopped.";
    await mention(ana.page, ["Atlas"], request);
    await expect(cards(bruno.page).nth(2)).toHaveAttribute("data-state", "pending");
    await cards(bruno.page).nth(2).getByRole("button", { name: "Approve", exact: true }).click();
    for (const person of [ana, bruno, owner])
      await expect(cards(person.page).nth(2)).toHaveAttribute("data-state", "done");
    await expect.poll(() => model.streamed).toBe(streamedBefore + 1);
    expect(continuedFromAction).toBe(true);
    expect(await creations()).toEqual([
      { operation: "create_issue", args: { title: TITLE, team: "ENG" } },
      { operation: "create_issue", args: { title: "Record the completed handoff", team: "ENG" } },
    ]);
    await expect(requestArticle(owner.page, request).getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await requestArticle(bruno.page, request).getByRole("button", { name: "Stop", exact: true }).click();
    const dialog = bruno.page.getByRole("alertdialog", { name: "Stop Atlas?", exact: true });
    const stoppedResponse = bruno.page.waitForResponse(
      (response) => response.url().endsWith("/stop") && response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    expect((await stoppedResponse).status()).toBe(202);
    const stoppedLine = (page: Page) =>
      conversation(page).getByRole("note").filter({ hasText: "Bruno Martins stopped Atlas." });
    for (const person of [ana, bruno, owner]) {
      await expect(stoppedLine(person.page)).toContainText("Created an issue in Linear");
      await expect(messages(person.page).filter({ hasText: CANARY })).toHaveCount(0);
      await expect(replies(person.page)).toHaveCount(6);
      await expect(person.page.getByRole("status", { name: "Agents working" })).toHaveCount(0);
      expect(await person.page.evaluate(() => window.actionsNotices.leaks)).toBe(0);
    }
    await expect.poll(() => model.abandoned).toBe(abandonedBefore + 1);
    draft.open();
    await send(ana.page, "After the stop, the conversation continues.");
    const log = await events(ana, path);
    const approval = log.filter((event) => event.type === "approval.requested").at(-1);
    const stopped = log.find(
      (event) =>
        event.type === "run.state_changed" &&
        event.payload.runId === approval?.payload.runId &&
        event.payload.status === "cancelled" &&
        event.payload.reason === "stopped",
    );
    const detail = await bodyOf<{ members: Array<{ name: string; userId: string }> }>(await api(ana, "GET", path), 200);
    const brunoId = detail.members.find((member) => member.name === "Bruno Martins")?.userId;
    expect(brunoId).toMatch(/^user_/);
    expect(stopped?.payload).toMatchObject({
      status: "cancelled",
      stoppedBy: brunoId,
      actions: [{ approvalId: approval?.payload.approvalId, toolName: "Linear", operation: "create_issue" }],
    });
    expect(log.some((event) => event.type === "message.posted" && event.payload.text.includes(CANARY))).toBe(false);
    for (const person of [ana, bruno, owner]) {
      await expect(
        messages(person.page).filter({ hasText: "After the stop, the conversation continues." }),
      ).toHaveCount(1);
      await expect(messages(person.page).filter({ hasText: CANARY })).toHaveCount(0);
      expect(await person.page.evaluate(() => window.actionsNotices.leaks)).toBe(0);
      await person.page.reload();
      await expect(stoppedLine(person.page)).toContainText("Created an issue in Linear");
      await expect(replies(person.page)).toHaveCount(6);
      await expect(messages(person.page).filter({ hasText: CANARY })).toHaveCount(0);
    }
    expect(model.received).toBe(before + 2);
    expect(await creations()).toEqual([
      { operation: "create_issue", args: { title: TITLE, team: "ENG" } },
      { operation: "create_issue", args: { title: "Record the completed handoff", team: "ENG" } },
    ]);
    // Stopping flushes the worker's telemetry before the privacy checks, including the final stopped event.
    if (worker) {
      await stopRunWorker(worker);
      worker = undefined;
    }
    const privateText = [
      TITLE,
      CANARY,
      "Expired action must not run",
      "Record the completed handoff",
      "Create the checkout handoff issue in ENG.",
      "Ask for an issue and leave its approval undecided.",
      "Compute the handoffs and summarize the verified number.",
      "Ana's queue request.",
      "Bruno's queue request.",
      request,
      "After the stop, the conversation continues.",
      "The verified number is 731.",
      "Created ENG-2 in Linear.",
      "The request expired; no issue was created.",
      "Summary: 731 verified handoffs.",
      "Scheduled answer for Ana.",
      "Scheduled answer for Bruno.",
    ];
    const logs = `${await readFile(stackInfo().apiLogFile, "utf8")}\n${workerLogs.join("\n")}`;
    for (const text of privateText) {
      expect(logs.includes(text)).toBe(false);
      expect(telemetry.raw.some((entry) => entry.body.includes(text))).toBe(false);
    }
  });
});

import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { RoomEventsResponse } from "../packages/contracts/src/index.ts";
import {
  deliverNoticeCheckpoint,
  NOTICE_CHECKPOINT_TEXT,
  OWNER_CHECKPOINT_TEXT,
  recordNotices,
} from "./support/actions-notices.ts";
import { ActionsRuntime } from "./support/actions-runtime.ts";
import {
  api,
  bodyOf,
  composer,
  conversation,
  messages,
  type Person,
  send,
  test,
  tick,
} from "./support/collaboration.ts";
import type { FakeModelAnswer } from "./support/fake-model.ts";
import { expectRoomDot, expectRoomMark } from "./support/room-marks.ts";
import { stackInfo } from "./support/stack.ts";

// #393: the six steps of #394, with the real stack and third parties faked only at the network edge. Its name sorts
// after the Library journeys: the Tool given to Atlas here must not change their starting agent configuration.

const CANARY = "canary-393-stopped-reply";
const TITLE = "Repair the checkout handoff";
const runtime = new ActionsRuntime();
const model = runtime.model;

test.beforeAll(() => runtime.start());
test.afterAll(() => runtime.close());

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
  await test.step("1. the Owner connects Linear for Delivery and assigns it to Atlas", () => connectLinear(owner));

  const ana = await signIn("Ana Souza", (context) => context.addInitScript(recordNotices));
  const bruno = await signIn("Bruno Martins", (context) => context.addInitScript(recordNotices));
  const { rooms } = await bodyOf<{ rooms: Array<{ id: string; name: string }> }>(await api(ana, "GET", "/rooms"), 200);
  const room = rooms.find((each) => each.name === "Action desk");
  expect(room).toBeDefined();
  if (!room) throw new Error("Action desk is missing from the demo data");
  const path = `/rooms/${room.id}`;
  const journey: Journey = { ana, bruno, owner, path, roomId: room.id };
  await Promise.all([ana.page.goto(path), owner.page.goto(path), elsewhere(bruno)]);
  for (const person of [ana, bruno, owner])
    await expect.poll(() => person.page.evaluate(() => window.actionsNotices.ready)).toBeGreaterThan(0);

  // fails if: writes run without approval, arguments differ, a repeated decision creates twice, or approval/completion
  // notices fail to reach the active member and requester while they are in another Room.
  await test.step("2. Ana requests an issue, Bruno approves the exact arguments, and Linear creates it once", () =>
    approveIssueOnce(journey));

  // fails if: an undecided request never expires, runs its action, or the model continues without learning the expiry.
  await test.step("3. an undecided request expires and the Room shows Expired without creating an issue", () =>
    expireApproval(journey));

  // fails if: the activity board omits the earlier run, wait_for_run does not wait, or Redator invents the number
  // instead of reading the actual reply returned by that Tool.
  await test.step("4. Analista and Redator start together, Redator waits and uses Analista's number", () =>
    collaborateWithAgents(journey));

  // fails if: two requests to Atlas overlap or get lost, Queued never becomes Working, or a reply points to
  // the other person's request.
  await test.step("5. Ana and Bruno request Atlas together and the queued request starts after the first ends", () =>
    queueConcurrentRequests(journey));

  // fails if: a member cannot stop someone else's run, its executed action is lost from the record, or any generated
  // text of the stopped answer reaches either browser, a later history read, the Room log or telemetry.
  await test.step("6. Bruno stops Atlas after its action and no text of the held answer reaches the Room", () =>
    stopAfterAction(journey));
});

type Journey = { ana: Person; bruno: Person; owner: Person; path: string; roomId: string };

async function connectLinear(owner: Person) {
  const page = owner.page;
  await page.goto("/library/tools");
  await page.getByRole("button", { name: "Add tool", exact: true }).first().click();
  // #623, #708: "Add tool" opens on the catalog, "Add tools"; the fake Linear of the stack is a custom server, added
  // with Add MCP server in a dialog over it.
  await page
    .getByRole("dialog", { name: "Add tools", exact: true })
    .getByRole("button", { name: "Add MCP server" })
    .click();
  const add = page.getByRole("dialog", { name: "Add MCP server", exact: true });
  // #622: the shared account signs in by default; this journey gives the fake server's token.
  await add.getByRole("button", { name: "Use a token instead", exact: true }).click();
  await add.getByRole("textbox", { name: "Name", exact: true }).fill("Linear");
  await add.getByRole("textbox", { name: "Address", exact: true }).fill(stackInfo().toolServer.url);
  await add.getByRole("textbox", { name: "Token", exact: true }).fill(stackInfo().toolServer.token);
  await add.getByRole("textbox", { name: "Account", exact: true }).fill("agora-bot@northwind.test");
  await add.getByRole("button", { name: "Set up connection", exact: true }).click();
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
  // #431: the editor is a page, and Save of an agent that exists goes through Review changes.
  const edit = page.getByRole("form", { name: "Edit Atlas", exact: true });
  await tick(edit.getByRole("checkbox", { name: /Linear/ }));
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review changes", exact: true });
  await review.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/agents$/);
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
      operations: operations.map(({ name, access }) => ({ name, access })).sort((a, b) => a.name.localeCompare(b.name)),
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
}

async function approveIssueOnce({ ana, bruno, owner, path, roomId }: Journey) {
  const finish = runtime.hold();
  let resumedWithResult = false;
  model.willAnswer({ kind: "tool_call", name: "linear__create_issue", args: { title: TITLE, team: "ENG" } }, (body) => {
    resumedWithResult = outputsOf(body).some((text) => text.includes('"id":"ENG-2"'));
    return {
      kind: "reply",
      text: resumedWithResult ? "Created ENG-2 in Linear." : "Missing Linear result.",
      after: finish.opened,
    };
  });
  await mention(ana.page, ["Atlas"], "Create the checkout handoff issue in ENG.");
  await expect(cards(ana.page)).toHaveAttribute("data-state", "pending");
  await expect(roomLink(bruno.page, path).getByRole("img", { name: "Approval needed", exact: true })).toBeVisible();
  await expectRoomMark(roomLink(bruno.page, path), "Approval needed", "rgb(240, 180, 41)", "approval-sidebar.png");
  await expectRoomDot(
    roomLink(bruno.page, path).getByRole("img", { name: "Approval needed", exact: true }),
    "rgb(240, 180, 41)",
  );
  expect(await bruno.page.evaluate(() => window.actionsNotices.attention)).toEqual([
    { roomId: roomId, kind: "working", keys: ["kind", "roomId"] },
    { roomId: roomId, kind: "approvals", keys: ["kind", "roomId"] },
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
  await expect(roomLink(ana.page, path).getByRole("img", { name: "Approval needed", exact: true })).toHaveCount(0);
  finish.open();
  await expect(roomLink(ana.page, path).getByRole("img", { name: "Mentioned", exact: true })).toBeVisible();
  await expectRoomMark(roomLink(ana.page, path), "Mentioned", "rgb(140, 169, 255)", "mention-sidebar.png");
  expect(await ana.page.evaluate(() => window.actionsNotices.mentioned)).toEqual([roomId]);
  expect(await owner.page.evaluate(() => window.actionsNotices.attention)).toEqual([]);
  const log = await events(ana, path);
  expect(log.filter((event) => event.type === "approval.approved")).toHaveLength(1);
  expect(log.filter((event) => event.type === "action.finished")).toHaveLength(1);
  const states = log.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.runId === request.payload.runId ? [event.payload.status] : [],
  );
  expect(states).toEqual(["queued", "working", "awaiting_approval", "working", "done"]);
  const ofTheRun = () =>
    runtime.telemetry.spans.filter((span) => span.attributes["agora.run.id"] === request.payload.runId);
  // ADR-0072: V3 still pauses for approval and resumes in a second remote generation.
  // fails if: either generation disappears or loses the requested run's id.
  await expect.poll(() => ofTheRun().filter((span) => span.name === "RunActivity:generateReplyV3").length).toBe(2);
  const generation = runtime.telemetry.spans.find(
    (span) => span.name === "chat gpt-5-mini" && span.attributes["agora.run.id"] === request.payload.runId,
  );
  expect(generation).toBeDefined();
  for (const [name, count] of [
    ["RunActivity:generateReplyV3", 2],
    ["RunActivity:requestApproval", 1],
    ["RunActivity:resumeAfterDecision", 1],
    ["RunActivity:executeAction", 1],
    ["RunActivity:postGatedReplyV3", 1],
  ] as const) {
    await expect
      .poll(() => ofTheRun().filter((span) => span.traceId === generation?.traceId && span.name === name).length)
      .toBe(count);
  }
  const checkpointId = await deliverNoticeCheckpoint({ ana, bruno, owner });
  // fails if: completion is also announced to Bruno or to the Owner who never requested this run.
  expect(await ana.page.evaluate(() => window.actionsNotices.mentioned)).toEqual([roomId, checkpointId]);
  expect(await bruno.page.evaluate(() => window.actionsNotices.mentioned)).toEqual([checkpointId]);
  expect(await owner.page.evaluate(() => window.actionsNotices.mentioned)).toEqual([checkpointId]);
  expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
  await ana.page.goto(path);
  for (const person of [ana, bruno, owner]) await expect(replies(person.page)).toHaveText(["Created ENG-2 in Linear."]);
  const privateText = [TITLE, CANARY];
  const apiLogs = await readFile(stackInfo().apiLogFile, "utf8");
  // fails if: the stack suppresses info logs, making a message-content leak at that level invisible.
  expect(apiLogs.includes('"level":"info"')).toBe(true);
  expect(apiLogs.includes('"msg":"room message mentioned agents"')).toBe(true);
  const logs = `${apiLogs}\n${runtime.workerLogs()}`;
  for (const text of privateText) expect(logs.includes(text)).toBe(false);
}

async function expireApproval({ ana, bruno, owner, path }: Journey) {
  await runtime.restartWorker("3000");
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
  for (const person of [ana, bruno])
    await expect(roomLink(person.page, path).getByRole("img", { name: "Approval needed", exact: true })).toHaveCount(0);
  await expect(roomLink(owner.page, path)).toHaveCount(0);
  expect(learnedExpiry).toBe(true);
  expect((await events(ana, path)).filter((event) => event.type === "approval.expired")).toHaveLength(1);
  expect(await creations()).toEqual([{ operation: "create_issue", args: { title: TITLE, team: "ENG" } }]);
  await runtime.restartWorker("60000");
}

async function collaborateWithAgents({ ana, bruno, owner }: Journey) {
  const analyst = runtime.hold();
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
}

async function queueConcurrentRequests({ ana, bruno, owner }: Journey) {
  const first = runtime.hold();
  const second = runtime.hold();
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
}

async function stopAfterAction({ ana, bruno, owner, path }: Journey) {
  const draft = runtime.hold();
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
    await expect(messages(person.page).filter({ hasText: "After the stop, the conversation continues." })).toHaveCount(
      1,
    );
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
  await runtime.stopWorker();
  const privateText = [
    TITLE,
    CANARY,
    NOTICE_CHECKPOINT_TEXT,
    OWNER_CHECKPOINT_TEXT,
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
  const logs = `${await readFile(stackInfo().apiLogFile, "utf8")}\n${runtime.workerLogs()}`;
  for (const text of privateText) {
    expect(logs.includes(text)).toBe(false);
    expect(runtime.telemetry.raw.some((entry) => entry.body.includes(text))).toBe(false);
  }
}

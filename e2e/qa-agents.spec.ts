import { randomUUID } from "node:crypto";
import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  AgentResponse,
  RoomCandidatesResponse,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
} from "../packages/contracts/src/index.ts";
import { composer, online, onlineFace } from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { expectRoomDot } from "./support/room-marks.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

let model: FakeModel;
let worker: Service | undefined;
const contexts: BrowserContext[] = [];
const releases: Array<() => void> = [];

function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  releases.push(resolve);
  return { opened: promise, open: resolve };
}

test.beforeEach(async () => {
  model = new FakeModel();
  worker = await startRunWorker(await model.start());
});

test.afterEach(async () => {
  for (const release of releases.splice(0)) release();
  const closed = await Promise.allSettled(contexts.splice(0).map((context) => context.close()));
  try {
    if (worker) await stopRunWorker(worker);
  } finally {
    worker = undefined;
    await model.stop();
  }
  expect(closed.filter((result) => result.status === "rejected")).toHaveLength(0);
});

async function signedIn(browser: Browser, name: string) {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  return page;
}

// Fixtures use the public API; the collaboration itself goes through both browsers and the real SSE connection.
async function sharedRoom(browser: Browser, agentCount = 1) {
  const owner = await signedIn(browser, "Helena Prado");
  const member = await signedIn(browser, "Julia Reis");
  const suffix = randomUUID().slice(0, 8);
  const name = `QA collaboration ${suffix}`;
  const headers = { origin: new URL(stackInfo().webUrl).origin };
  const created = await owner.request.post("/api/rooms", { headers, data: { name } });
  expect(created.status()).toBe(201);
  const room = RoomCreatedResponse.parse(await created.json());
  const candidates = await owner.request.get(`/api/rooms/${room.id}/candidates`);
  expect(candidates.status()).toBe(200);
  const julia = RoomCandidatesResponse.parse(await candidates.json()).people.find(
    (person) => person.name === "Julia Reis",
  );
  if (!julia) throw new Error("The seeded member is missing");
  const added = await owner.request.post(`/api/rooms/${room.id}/members`, {
    headers,
    data: { eventId: randomUUID(), userId: julia.userId },
  });
  expect(added.status()).toBe(201);
  RoomEvent.parse(await added.json());
  const agents: string[] = [];
  for (let index = 0; index < agentCount; index++) {
    const agentName = `QA${index + 1} ${suffix}`;
    const response = await owner.request.post("/api/agents", {
      headers,
      data: {
        name: agentName,
        description: "QA collaborator",
        instructions: "Answer the request.",
        model: "gpt-6-luna",
      },
    });
    expect(response.status()).toBe(201);
    const agent = AgentResponse.parse(await response.json());
    const linked = await owner.request.post(`/api/rooms/${room.id}/agents`, {
      headers,
      data: { eventId: randomUUID(), agentId: agent.id },
    });
    expect(linked.status()).toBe(201);
    RoomEvent.parse(await linked.json());
    agents.push(agentName);
  }
  // Use the application's own address rather than assuming a route shape.
  await owner.reload();
  const link = owner.getByRole("list", { name: "Rooms" }).getByRole("link", { name, exact: true });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  if (!href) throw new Error("The Room link has no address");
  await Promise.all([owner.goto(href), member.goto(href)]);
  for (const page of [owner, member]) {
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(composer(page)).toBeVisible();
  }
  return { owner, member, agents, room, name };
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversation" });
const replies = (page: Page) => conversation(page).locator('[data-actor="agent"]');
const working = (page: Page) => page.getByRole("status", { name: "Agents working" });

async function compose(page: Page, agents: string[], request: string) {
  const box = composer(page);
  for (const name of agents) {
    await box.pressSequentially(`@${name}`);
    await page
      .getByRole("listbox", { name: "Mention" })
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await box.pressSequentially(" ");
  }
  await box.pressSequentially(request);
}

async function send(page: Page, agents: string[], request: string) {
  await compose(page, agents, request);
  await composer(page).press("Enter");
  await expect(conversation(page).getByTestId("message-text").filter({ hasText: request })).toHaveCount(1);
}

async function currentStates(page: Page, roomId: string) {
  const response = await page.request.get(`/api/rooms/${roomId}/events`);
  expect(response.status()).toBe(200);
  const latest = new Map<string, string>();
  for (const event of RoomEventsResponse.parse(await response.json()).events) {
    if (event.type === "run.state_changed") latest.set(event.payload.runId, event.payload.status);
  }
  return [...latest.values()].sort();
}

// fails if: three agents cannot start together, a fourth exceeds the Room cap, or either person cannot see its queue.
test("three agents work together and a fourth waits visibly until a slot opens", async ({ browser }) => {
  const { owner, member, agents, room } = await sharedRoom(browser, 4);
  const held = gate();
  const fourth = gate();
  model.willAnswer(
    { kind: "reply", text: "First of three.", after: held.opened },
    { kind: "reply", text: "Second of three.", after: held.opened },
    { kind: "reply", text: "Third of three.", after: held.opened },
    { kind: "reply", text: "Fourth after a slot opens.", after: fourth.opened },
  );
  await send(owner, agents.slice(0, 3), "Prepare three independent proposals.");
  await expect.poll(() => model.received).toBe(3);
  await send(member, agents.slice(3), "Prepare the fourth proposal.");
  await expect.poll(() => currentStates(owner, room.id)).toEqual(["queued", "working", "working", "working"]);
  expect(model.received).toBe(3);
  for (const page of [owner, member]) {
    // #873: a line per agent at work: the three running, and the fourth, queued, under its request.
    await expect(working(page).locator("[data-run]")).toHaveCount(3);
    for (const agent of agents.slice(0, 3)) await expect(working(page)).toContainText(agent);
    const request = conversation(page)
      .locator('[data-actor="self"], [data-actor="person"]')
      .filter({ hasText: "Prepare the fourth proposal." });
    await expect(request).toBeVisible();
    await expect.soft(request.getByText("Queued", { exact: true })).toBeVisible({ timeout: 2_000 });
  }
  held.open();
  await expect.poll(() => model.received).toBe(4);
  for (const page of [owner, member]) {
    await expect(replies(page)).toHaveCount(3);
    await expect(working(page)).toContainText(agents[3] ?? "Missing fourth agent");
  }
  fourth.open();
  for (const page of [owner, member]) {
    await expect(replies(page)).toHaveCount(4);
    await expect(working(page)).toHaveCount(0);
  }
});

// fails if: the sixth waiting request bypasses the cap, the accepted requests overlap, or rejection loses the draft.
test("one agent serves five waiting requests in order and preserves a refused sixth draft", async ({ browser }) => {
  // ADR-0122: a message to an agent at work steers its run instead of queueing, so the queue forms behind the Room's
  // cap: three agents hold the Room's places, and the fourth, not yet at work, gets every request as a run of its own.
  const { owner, member, agents, room } = await sharedRoom(browser, 4);
  const waiting = agents[3] ?? "Missing fourth agent";
  const held = gate();
  for (let index = 1; index <= 3; index++) {
    model.willAnswer({ kind: "reply", text: `Active response ${index}.`, after: held.opened });
  }
  for (let index = 1; index <= 5; index++) {
    model.willAnswer({ kind: "reply", text: `Queued response ${index}.` });
  }
  await send(owner, agents.slice(0, 3), "Start the active requests.");
  await expect.poll(() => model.received).toBe(3);
  for (let index = 1; index <= 5; index++) await send(member, [waiting], `Waiting request ${index}.`);
  await expect
    .poll(() => currentStates(owner, room.id))
    .toEqual(["queued", "queued", "queued", "queued", "queued", "working", "working", "working"]);
  expect(model.received).toBe(3);
  await compose(member, [waiting], "Sixth waiting request must stay here.");
  const rejected = member.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith(`/rooms/${room.id}/messages`),
  );
  await composer(member).press("Enter");
  const response = await rejected;
  expect(response.status()).toBe(409);
  expect((await response.json()).code).toBe("agent_queue_full");
  await expect.soft(composer(member)).toHaveValue(/Sixth waiting request must stay here\./, { timeout: 2_000 });
  await expect
    .soft(member.getByText(`${waiting} already has 5 requests waiting here. Try again when one finishes.`))
    .toBeVisible({ timeout: 2_000 });
  await expect(
    conversation(owner).getByTestId("message-text").filter({ hasText: "Sixth waiting request" }),
  ).toHaveCount(0);
  held.open();
  for (const page of [owner, member]) {
    await expect(replies(page)).toHaveCount(8);
    await expect(working(page)).toHaveCount(0);
    // The three held replies are posted independently, so only the waiting agent's own replies keep an order: each
    // names its request, which mentions that agent.
    const active = await replies(page).filter({ hasNotText: waiting }).getByTestId("message-text").allTextContents();
    expect(active.sort()).toEqual(["Active response 1.", "Active response 2.", "Active response 3."]);
    const served = replies(page).filter({ hasText: waiting });
    await expect(served.getByTestId("message-text")).toHaveText([
      "Queued response 1.",
      "Queued response 2.",
      "Queued response 3.",
      "Queued response 4.",
      "Queued response 5.",
    ]);
    const requests = await served.getByRole("button", { name: /^Go to the request of / }).allTextContents();
    expect(requests.map((text) => text.match(/Waiting request \d\./)?.[0])).toEqual([
      "Waiting request 1.",
      "Waiting request 2.",
      "Waiting request 3.",
      "Waiting request 4.",
      "Waiting request 5.",
    ]);
  }
  expect(model.received).toBe(8);
});

// fails if: a fourth mention is partly accepted or its refusal loses the request instead of keeping it editable.
test("a message mentioning four agents is refused atomically and stays editable", async ({ browser }) => {
  const { owner, member, agents, room } = await sharedRoom(browser, 4);
  await compose(member, agents, "This request exceeds the mention limit.");
  const rejected = member.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith(`/rooms/${room.id}/messages`),
  );
  await composer(member).press("Enter");
  const response = await rejected;
  expect(response.status()).toBe(409);
  expect((await response.json()).code).toBe("too_many_agents");
  expect(model.received).toBe(0);
  expect(await currentStates(owner, room.id)).toEqual([]);
  await expect(conversation(owner).getByTestId("message-text")).toHaveCount(0);
  await expect.soft(composer(member)).toHaveValue(/This request exceeds the mention limit\./, { timeout: 2_000 });
  await expect
    .soft(member.getByText("Mention up to 3 agents in one message.", { exact: true }))
    .toBeVisible({ timeout: 2_000 });
});

// fails if: a short conversation leaves its live working line far above the composer instead of following the approved Room layout.
test("a short conversation rests above the composer while its agent works", async ({ browser }) => {
  const { owner, agents } = await sharedRoom(browser);
  const held = gate();
  model.willAnswer({ kind: "reply", text: "The answer.", after: held.opened });
  await send(owner, agents, "Summarize the launch risks.");
  await expect(working(owner)).toBeVisible();
  const line = await working(owner).boundingBox();
  // #434 reserves feedback above the field; measure the whole composer, including that space.
  const composerBox = await composer(owner).locator("xpath=ancestor::form/parent::*").boundingBox();
  if (!line || !composerBox) throw new Error("Missing conversation layout");
  expect(composerBox.y - line.y - line.height).toBeLessThan(60);
  held.open();
  await expect(replies(owner)).toHaveCount(1);
  const request = conversation(owner).locator('[data-actor="self"]').getByTestId("message-text");
  const before = await request.boundingBox();
  await replies(owner)
    .getByRole("button", { name: /^Go to the request of / })
    .click();
  await expect(conversation(owner).locator('[data-highlighted="true"]')).toBeVisible();
  const highlighted = await request.boundingBox();
  if (!before || !highlighted) throw new Error("Missing highlighted request layout");
  // #873 highlights the request without shifting its text or changing the reading axis.
  expect(highlighted.x - before.x).toBe(0);
});

// fails if: a request far above, its line off screen and not laid out (#468), is not where its reply's quote leads
test("a reply's quote leads to its request sixty messages above, off screen", async ({ browser }) => {
  const { owner, agents, room } = await sharedRoom(browser);
  const held = gate();
  model.willAnswer({ kind: "reply", text: "The answer far below.", after: held.opened });
  await send(owner, agents, "The request far above.");
  await expect(working(owner)).toBeVisible();
  const headers = { origin: new URL(stackInfo().webUrl).origin };
  for (let index = 0; index < 60; index++) {
    const posted = await owner.request.post(`/api/rooms/${room.id}/messages`, {
      headers,
      data: { eventId: randomUUID(), text: `Between ${index}` },
    });
    expect(posted.status()).toBe(201);
  }
  await expect(conversation(owner).getByTestId("message-text").filter({ hasText: "Between 59" })).toBeVisible();
  held.open();
  await expect(replies(owner)).toHaveCount(1);
  const request = conversation(owner)
    .locator('[data-actor="self"]')
    .filter({ has: owner.getByTestId("message-text").filter({ hasText: "The request far above." }) });
  await expect(request).not.toBeInViewport();

  await replies(owner)
    .getByRole("button", { name: /^Go to the request of / })
    .click();

  await expect(request).toHaveAttribute("data-highlighted", "true");
  await expect(request).toBeInViewport();
});

// fails if: the Stop alert drifts from the approved 1440 × 900 screen, or Cancel sends a stop request.
test("the Stop confirmation matches its approved placement and Cancel keeps the run working", async ({ browser }) => {
  const { owner, agents, room } = await sharedRoom(browser);
  await owner.setViewportSize({ width: 1440, height: 900 });
  const held = gate();
  model.willAnswer({ kind: "reply", text: "The answer after Cancel.", after: held.opened });
  await send(owner, agents, "Keep working if I cancel Stop.");
  await expect(working(owner)).toBeVisible();
  await owner.getByRole("button", { name: "Stop", exact: true }).click();
  const dialog = owner.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect.poll(async () => Math.round((await dialog.boundingBox())?.y ?? 0)).toBe(300);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(working(owner)).toBeVisible();
  expect(await currentStates(owner, room.id)).toEqual(["working"]);
  held.open();
  await expect(replies(owner)).toHaveCount(1);
});

// fails if: presence omits the other person, a departed member stays online, or work in another Room is invisible.
test("presence tracks each browser and the sidebar marks an agent working in another Room", async ({
  browser,
}, testInfo) => {
  const { owner, member, agents, name } = await sharedRoom(browser);
  await member.setViewportSize({ width: 1440, height: 900 });
  await expect(onlineFace(owner, "Julia Reis")).toBeVisible();
  await expect(onlineFace(member, "Helena Prado")).toBeVisible();
  const awayName = `QA away ${randomUUID().slice(0, 8)}`;
  const awayResponse = await member.request.post("/api/rooms", {
    headers: { origin: new URL(stackInfo().webUrl).origin },
    data: { name: awayName },
  });
  expect(awayResponse.status()).toBe(201);
  RoomCreatedResponse.parse(await awayResponse.json());
  await member.reload();
  await expect(composer(member)).toBeVisible();
  const held = gate();
  model.willAnswer({ kind: "reply", text: "Background collaborator finished.", after: held.opened });
  await send(owner, agents, "Work while the other person leaves.");
  await expect(working(member)).toBeVisible();
  const roomLink = member.getByRole("list", { name: "Rooms" }).getByRole("link", { name: new RegExp(`^${name}`) });
  await openSidebarPage(member, "Work", awayName);
  await expect(member.getByRole("heading", { level: 1, name: awayName })).toBeVisible();
  await expect(online(owner)).toHaveCount(0);
  await member.screenshot({ path: testInfo.outputPath("sidebar-on-arrival.png") });
  await testInfo.attach("working-mark-count", {
    body: JSON.stringify({ count: await roomLink.getByRole("img", { name: "Agent working", exact: true }).count() }),
    contentType: "application/json",
  });
  await expect(roomLink.getByRole("img", { name: "Agent working", exact: true })).toBeVisible();
  const mark = roomLink.getByRole("img", { name: "Agent working", exact: true });
  expect(
    await mark.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height, color: getComputedStyle(element).color };
    }),
  ).toEqual({ width: 18, height: 18, color: "rgb(29, 106, 62)" });
  await expectRoomDot(mark, "rgb(29, 106, 62)");
  const screenshot = testInfo.outputPath("working-sidebar.png");
  await member.screenshot({ path: screenshot });
  await testInfo.attach("working-sidebar", { path: screenshot, contentType: "image/png" });
  await mark.hover();
  await expect(member.getByRole("tooltip")).toHaveText("Agent working");
  await member.mouse.move(0, 0);
  await member.emulateMedia({ reducedMotion: "reduce" });
  expect(await mark.locator("span").evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
  await member.emulateMedia({ reducedMotion: "no-preference" });
  expect(await mark.locator("span").evaluate((element) => getComputedStyle(element).animationDuration)).toBe("2.4s");
  held.open();
  await expect(replies(owner)).toHaveCount(1);
  await expect(working(owner)).toHaveCount(0);
  await expect(roomLink.getByRole("img")).toHaveCount(0);
  const again = gate();
  model.willAnswer({ kind: "reply", text: "Started while away.", after: again.opened });
  await send(owner, agents, "Start after the other person has already left.");
  await expect(mark).toBeVisible();
  again.open();
  await expect(replies(owner)).toHaveCount(2);
  await expect(mark).toHaveCount(0);
  await roomLink.click();
  await expect(replies(member).getByTestId("message-text")).toHaveText([
    "Background collaborator finished.",
    "Started while away.",
  ]);
  await expect(onlineFace(member, "Helena Prado")).toBeVisible();
});

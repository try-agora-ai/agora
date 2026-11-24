import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { changeAgentKnowledge } from "./support/agent-knowledge.ts";
import {
  api,
  bodyOf,
  citationCard,
  composer,
  conversation,
  gate,
  leaveCitation,
  messages,
  openCitation,
  type Person,
  send,
  syncedSource,
  test,
  tick,
} from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";

// People and agents working together, from the QA of 2026-10-26: Helena and Julia in browsers of their own, in a
// Room of their own per test, with agents made for it and a fake model whose replies the test holds and releases.
// The journeys that QA found broken belong to the issues that fix them (#392, #417) and are not here. The file's name
// sorts after library-na-room.spec.ts, which connects Google Drive itself: Playwright runs the files in name order, on
// one stack.

let model: FakeModel;
let worker: Service | undefined;
const holds: Array<() => void> = [];

/** A hold on a reply that the end of the test releases, whatever its end, so no run outlives it. */
function held() {
  const hold = gate();
  holds.push(hold.open);
  return hold;
}

// A model and a run worker per test: a reply scripted for one test never reaches another.
test.beforeEach(async () => {
  model = new FakeModel();
  worker = await startRunWorker(await model.start());
});

test.afterEach(async () => {
  for (const open of holds.splice(0)) open();
  try {
    if (worker) await stopRunWorker(worker);
  } finally {
    worker = undefined;
    await model.stop();
  }
});

type SharedRoom = { owner: Person; member: Person; agents: string[]; roomId: string; name: string };

/**
 * A Room of Helena's with Julia and `agentCount` agents made for it, both people in it: set up through the API, while
 * the collaboration itself goes through the two browsers and the real SSE connection.
 */
async function sharedRoom(signIn: (name: string) => Promise<Person>, agentCount = 1): Promise<SharedRoom> {
  const owner = await signIn("Helena Prado");
  const member = await signIn("Julia Reis");
  const suffix = randomUUID().slice(0, 8);
  const name = `Agents ${suffix}`;
  const room = await bodyOf<{ id: string }>(await api(owner, "POST", "/rooms", { name }), 201);
  const candidates = await bodyOf<{ people: Array<{ userId: string; name: string }> }>(
    await api(owner, "GET", `/rooms/${room.id}/candidates`),
    200,
  );
  const julia = candidates.people.find((person) => person.name === "Julia Reis");
  if (!julia) throw new Error("Julia Reis, of the sample data, is missing");
  expect(
    (await api(owner, "POST", `/rooms/${room.id}/members`, { eventId: randomUUID(), userId: julia.userId })).status(),
  ).toBe(201);
  const agents: string[] = [];
  for (let index = 0; index < agentCount; index++) {
    // An HTTP status in the name must not be mistaken for a leaked provider error.
    const agentName = `Helper${index + 1} 503${suffix}`;
    const agent = await bodyOf<{ id: string }>(
      await api(owner, "POST", "/agents", {
        name: agentName,
        description: "A collaborator",
        instructions: "Answer the request.",
        model: "gpt-6-luna",
      }),
      201,
    );
    expect(
      (await api(owner, "POST", `/rooms/${room.id}/agents`, { eventId: randomUUID(), agentId: agent.id })).status(),
    ).toBe(201);
    agents.push(agentName);
  }
  await Promise.all([owner.page.goto(`/rooms/${room.id}`), member.page.goto(`/rooms/${room.id}`)]);
  for (const { page } of [owner, member]) {
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(composer(page)).toBeVisible();
  }
  return { owner, member, agents, roomId: room.id, name };
}

const replies = (page: Page) => conversation(page).locator('[data-actor="agent"]');
const working = (page: Page) => page.getByRole("status", { name: "Agents working" });

/** Writes a mention of each agent through the mention list, as a person does, then `request`. */
async function compose(page: Page, agents: string[], request: string) {
  for (const name of agents) {
    await composer(page).pressSequentially(`@${name}`);
    await page
      .getByRole("listbox", { name: "Mention" })
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await composer(page).pressSequentially(" ");
  }
  await composer(page).pressSequentially(request);
}

async function mention(page: Page, agents: string[], request: string) {
  await compose(page, agents, request);
  await composer(page).press("Enter");
  await expect(messages(page).filter({ hasText: request })).toHaveCount(1);
}

/** The latest state of each run of the Room, sorted, from its log as the API serves it. */
async function runStates(person: Person, roomId: string) {
  type Events = { events: Array<{ type: string; payload: { runId?: string; status?: string } }> };
  const { events } = await bodyOf<Events>(await api(person, "GET", `/rooms/${roomId}/events`), 200);
  const latest = new Map<string, string>();
  for (const event of events) {
    if (event.type === "run.state_changed") latest.set(event.payload.runId ?? "", event.payload.status ?? "");
  }
  return [...latest.values()].sort();
}

// fails if: two agents mentioned together do not work at once for both people, or a reply arriving erases a draft
test("two mentioned agents reply to both people while a member keeps writing", async ({ signIn }) => {
  const { owner, member, agents } = await sharedRoom(signIn, 2);
  const hold = held();
  model.willAnswer(
    { kind: "reply", text: "First collaborator reply.", after: hold.opened },
    { kind: "reply", text: "Second collaborator reply.", after: hold.opened },
  );
  await mention(owner.page, agents, "Compare the launch options.");
  await expect.poll(() => model.received).toBe(2);
  for (const { page } of [owner, member]) {
    for (const name of agents) await expect(working(page)).toContainText(name);
    await expect(replies(page)).toHaveCount(0);
  }
  await composer(member.page).pressSequentially("I am still writing my proposal");
  await expect(owner.page.getByRole("status", { name: "Typing" })).toContainText("Julia Reis");
  hold.open();
  for (const { page } of [owner, member]) {
    await expect(replies(page)).toHaveCount(2);
    await expect(working(page)).toHaveCount(0);
    // Both released at once: either may land first.
    expect((await replies(page).getByTestId("message-text").allTextContents()).sort()).toEqual([
      "First collaborator reply.",
      "Second collaborator reply.",
    ]);
  }
  await expect(composer(member.page)).toHaveValue("I am still writing my proposal");
  await expect(composer(member.page)).toBeFocused();
  await composer(member.page).press("Enter");
  await expect(messages(owner.page).filter({ hasText: "I am still writing" })).toHaveCount(1);
});

// fails if: two requests to the same agent at once overlap, one is lost, or an answer names the wrong person
test("two people request the same agent simultaneously and receive one answer per request", async ({ signIn }) => {
  const { owner, member, agents, roomId } = await sharedRoom(signIn);
  const first = held();
  const second = held();
  model.willAnswer(
    { kind: "reply", text: "First scheduled response.", after: first.opened },
    { kind: "reply", text: "Second scheduled response.", after: second.opened },
  );
  await Promise.all([
    compose(owner.page, agents, "Compare the owner's options."),
    compose(member.page, agents, "Compare the member's options."),
  ]);
  await Promise.all([composer(owner.page).press("Enter"), composer(member.page).press("Enter")]);
  // One run per agent at a time: the other request waits for it.
  await expect.poll(() => runStates(owner, roomId)).toEqual(["queued", "working"]);
  await expect.poll(() => model.received).toBe(1);
  for (const { page } of [owner, member]) await expect(working(page)).toContainText(agents[0] ?? "");
  first.open();
  await expect.poll(() => model.received).toBe(2);
  await expect.poll(() => runStates(owner, roomId)).toEqual(["done", "working"]);
  second.open();
  for (const { page } of [owner, member]) {
    await expect(replies(page).getByTestId("message-text")).toHaveText([
      "First scheduled response.",
      "Second scheduled response.",
    ]);
    await expect(working(page)).toHaveCount(0);
    await expect(replies(page).getByRole("button", { name: /^Go to the request of Helena Prado:/ })).toHaveCount(1);
    await expect(replies(page).getByRole("button", { name: /^Go to the request of Julia Reis:/ })).toHaveCount(1);
    await page.reload();
    await expect(replies(page)).toHaveCount(2);
  }
  expect(model.received).toBe(2);
});

// fails if: a provider failure shows its technical reason to anyone, or Try again answers twice
// fails if: an HTTP status in the agent's name is mistaken for a technical reason in the notice
// fails if: the Owner, who sees Runs and manages the agent, is not led to the run and the agent, or the member is (#648)
test("both people see a provider failure and the requester retries once while the other writes", async ({ signIn }) => {
  const { owner, member, agents } = await sharedRoom(signIn);
  const name = agents[0] ?? "";
  const notice = (page: Page) => page.getByRole("status", { name: `${name} needs attention` });
  model.willAnswer({ kind: "status", status: 503 }, { kind: "status", status: 503 });
  await mention(member.page, agents, "Recover this provider failure.");
  for (const { page, links } of [
    { ...owner, links: "See why in RunsEdit agent" },
    { ...member, links: "" },
  ]) {
    await expect(notice(page)).toContainText(`${name} couldn't respond`);
    await expect(notice(page)).toHaveText(`${name} couldn't respond${links}Try againDismiss`);
    await expect(working(page)).toHaveCount(0);
    await expect(replies(page)).toHaveCount(0);
    await expect(notice(page).getByRole("button", { name: "Try again" })).toBeVisible();
  }
  const hold = held();
  model.willAnswer({ kind: "reply", text: "Recovered provider response.", after: hold.opened });
  await composer(owner.page).pressSequentially("A draft during recovery");
  await notice(member.page).getByRole("button", { name: "Try again" }).click();
  for (const { page } of [owner, member]) {
    await expect(notice(page)).toHaveCount(0);
    await expect(working(page)).toContainText(name);
  }
  hold.open();
  for (const { page } of [owner, member]) {
    await expect(replies(page).getByTestId("message-text")).toHaveText(["Recovered provider response."]);
    await expect(working(page)).toHaveCount(0);
  }
  await expect(composer(owner.page)).toHaveValue("A draft during recovery");
  await member.page.reload();
  await expect(replies(member.page)).toHaveCount(1);
  await expect(notice(member.page)).toHaveCount(0);
  // The two failed attempts and the one retry.
  expect(model.received).toBe(3);
});

// fails if: a question to the group that names no agent gets no answer, or the answer comes from an agent the turn did
// not choose, or a line between the people calls an agent (#1328, #1343: the natural conversation, end to end)
test("a question to the group without a mention gets one answer from the agent the turn chose", async ({ signIn }) => {
  const { owner, member, agents } = await sharedRoom(signIn, 2);
  const chosen = agents[1] ?? "";
  const QUESTION = "Does anyone know when the launch ships?";
  // #1343: the lines the judge is asked about, by their text: the worker may still judge a line of an earlier test.
  const judged: string[] = [];
  model.willJudge(({ lines }) => {
    const text = lines.at(-1)?.text ?? "";
    judged.push(text);
    return text === QUESTION ? { agents: [chosen], reason: "to_the_group" } : { agents: [], reason: "between_people" };
  });
  model.willAnswer({ kind: "reply", text: "The launch ships on Friday morning." });

  await send(member.page, "Lunch was great today");
  await expect.poll(() => judged.includes("Lunch was great today")).toBe(true);
  await send(owner.page, QUESTION);
  await expect.poll(() => judged.includes(QUESTION)).toBe(true);
  for (const { page } of [owner, member]) {
    await expect(replies(page).getByTestId("message-text")).toHaveText(["The launch ships on Friday morning."]);
    await expect(replies(page)).toContainText(chosen);
    await expect(replies(page)).not.toContainText(agents[0] ?? "");
    await expect(replies(page).getByRole("button", { name: /^Go to the request of Helena Prado:/ })).toHaveCount(1);
    await expect(working(page)).toHaveCount(0);
  }
  // Only the question called an agent: the line between the people asked the judge and started no run.
  expect(model.received).toBe(1);
});

const PARTNER_TERMS_URL = "https://docs.google.com/document/d/1PartnerTerms000000000000doc/edit?usp=drivesdk";

// fails if: the sources differ between the two people, or a Collection the agent forgets while an answer is held leaks
// into it
test("both people can inspect citations and a removed Collection causes the held response to be redone", async ({
  signIn,
}) => {
  const { owner, member, agents, roomId, name } = await sharedRoom(signIn);
  const collection = `Partner sources ${roomId.slice(-8)}`;
  await syncedSource(owner.page, "Google Drive", "Partners");
  await owner.page.goto("/library/collections");
  await owner.page.getByRole("button", { name: "Create Collection", exact: true }).click();
  await owner.page.getByRole("button", { name: "Expand Google Drive" }).click();
  await tick(owner.page.getByRole("checkbox", { name: "Partners" }));
  await owner.page.getByRole("textbox", { name: "Name" }).fill(collection);
  // #931: Restricted, so the Room reads it only through the access given below.
  await owner.page.getByRole("combobox", { name: "Audience" }).selectOption("Restricted");
  await owner.page.getByRole("button", { name: "Create collection" }).click();
  await expect(owner.page.getByRole("heading", { level: 1, name: collection })).toBeVisible();
  await owner.page.getByRole("button", { name: "Give access" }).click();
  const access = owner.page.getByRole("dialog", { name: `Give access to ${collection}` });
  await tick(access.getByRole("checkbox", { name: /Julia Reis/ }));
  await access.getByRole("button", { name: "Give access" }).click();
  await expect(access).toHaveCount(0);
  // #758 (ADR-0082): the Room reads the Collection once its agent knows it.
  const helper = agents[0] ?? "";
  await changeAgentKnowledge(owner.page, helper, { add: [collection] });
  await expect(conversation(member.page).getByText(`${helper} brought ${collection}`)).toBeVisible();
  await owner.page.goto(`/rooms/${roomId}`);
  await expect(owner.page.getByRole("heading", { level: 1, name })).toBeVisible();

  model.willCheck(() => "supported");
  const searched: boolean[] = [];
  model.willAnswer(
    { kind: "tool_call", name: "search_library", args: { query: "partner discount" } },
    {
      kind: "reply",
      text: (chunks) => {
        const chunk = chunks.find((item) => item.title === "Partner terms");
        searched.push(chunk !== undefined);
        return chunk ? `Partners get a 10% discount. :cite[${chunk.ref}]` : "Missing partner source.";
      },
    },
  );
  await mention(member.page, agents, "Find the partner discount and cite its source.");
  const citation = (page: Page) =>
    replies(page).getByTestId("message-text").getByRole("link", { name: "Source 1: Partner terms, Google Drive" });
  for (const { page } of [owner, member]) {
    await expect(replies(page)).toHaveCount(1);
    await expect(working(page)).toHaveCount(0);
    // #435: the sources fold to their count, which opens them in Room context.
    await replies(page).getByRole("button", { name: "1 source" }).click();
    const context = page.getByRole("complementary", { name: "Sources" });
    await expect(context.getByRole("region", { name: "Sources" })).toContainText("Partner terms");
    await context.getByRole("button", { name: "Close Sources" }).click();
    await expect(citation(page)).toHaveAttribute("href", PARTNER_TERMS_URL);
    await expect(citation(page)).toHaveAttribute("target", "_blank");
    await citation(page).hover();
    await expect(citationCard(page).getByRole("blockquote")).toContainText("Partners get a 10% discount.");
    await leaveCitation(page);
  }
  await member.context.route("https://docs.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Partner terms</title>" }),
  );
  const origin = await openCitation(member.page, citation(member.page));
  await expect(origin).toHaveURL(PARTNER_TERMS_URL);
  await origin.close();
  await leaveCitation(member.page);
  expect(searched).toEqual([true]);

  const first = held();
  const redone = held();
  const firstRead: boolean[] = [];
  let redoStarted = false;
  model.willAnswer(
    { kind: "tool_call", name: "search_library", args: { query: "partner discount" } },
    {
      kind: "reply",
      after: first.opened,
      text: (chunks) => {
        const chunk = chunks.find((item) => item.title === "Partner terms");
        firstRead.push(chunk !== undefined);
        return chunk ? `Obsolete held answer. :cite[${chunk.ref}]` : "Missing held source.";
      },
    },
    {
      kind: "reply",
      after: redone.opened,
      text: () => {
        redoStarted = true;
        return "The Room now answers without the removed Collection.";
      },
    },
  );
  await mention(member.page, agents, "Check the discount again while access changes.");
  await expect.poll(() => firstRead).toEqual([true]);
  await changeAgentKnowledge(owner.page, helper, { remove: [collection] });
  await expect(conversation(member.page).getByText(`${helper} took ${collection} out`)).toBeVisible();
  await owner.page.goto(`/rooms/${roomId}`);
  await expect(owner.page.getByRole("heading", { level: 1, name })).toBeVisible();
  first.open();
  // The answer read with the removed Collection is dropped, and the same run generates again.
  await expect.poll(() => redoStarted).toBe(true);
  await expect.poll(() => runStates(owner, roomId)).toEqual(["done", "working"]);
  for (const { page } of [owner, member]) {
    await expect(working(page)).toContainText(agents[0] ?? "");
    await expect(replies(page)).toHaveCount(1);
  }
  redone.open();
  for (const { page } of [owner, member]) {
    await expect(replies(page)).toHaveCount(2);
    await expect(working(page)).toHaveCount(0);
    await expect(replies(page).last().getByTestId("message-text")).toHaveText(
      "The Room now answers without the removed Collection.",
    );
    await expect(conversation(page).getByText("Obsolete held answer.")).toHaveCount(0);
    await page.reload();
    await expect(replies(page)).toHaveCount(2);
    await expect(
      replies(page)
        .first()
        .getByRole("link", { name: /Source 1: Partner terms/ }),
    ).toBeVisible();
    await expect(conversation(page).getByText("Obsolete held answer.")).toHaveCount(0);
  }
});

// fails if: a mentioned agent's social closure is shown as a reply, lost on reload, or attributed to someone else
test("a mentioned agent reacts instead of replying", async ({ signIn }, testInfo) => {
  model.willAnswer({ kind: "reply", text: "🙏" });
  const { owner, member, agents } = await sharedRoom(signIn);
  await mention(owner.page, agents, "thanks!");
  for (const { page } of [owner, member]) {
    await expect(conversation(page).getByRole("button", { name: "🙏 1 reaction. React" })).toBeVisible();
    await expect(replies(page)).toHaveCount(0);
    await expect(working(page)).toHaveCount(0);
  }
  await owner.page.reload();
  const reaction = conversation(owner.page).getByRole("button", { name: "🙏 1 reaction. React" });
  await expect(reaction).toHaveAttribute("title", agents[0] ?? "");
  for (const width of [1440, 320]) {
    await owner.page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"] as const) {
      await owner.page.emulateMedia({ colorScheme });
      await expect(owner.page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await expect(reaction).toBeVisible();
      await owner.page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath(`agent-reaction-${width}-${colorScheme}.png`),
        fullPage: true,
      });
    }
  }
});

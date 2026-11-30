import { type Browser, expect, type Page, test } from "@playwright/test";
import { openSidebarArea } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// #457: the web as it ships is split by area (Work with the Room and, #474, Manage; Library), and the Markdown
// parser is a chunk of its own. What a person downloads and sees while those chunks are on their way, on the built web
// the stack serves. Where a journey needs data the demo does not have (an agent's reply with links), the API is faked
// at the browser's edge, the realtime connection included.

/** The chunks of the areas and of the parser, as `vite build` names them. */
const AREA_CHUNK = /\/assets\/(Work|library-area|parse-markdown)-[\w-]+\.js$/;

const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const WORKSPACE = { id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Acme", slug: "acme-1a2b3c" };
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
};
const ROOM_DETAIL = {
  ...ROOM,
  members: [
    { userId: USER.id, name: USER.name, role: "admin" },
    { userId: BEA, name: "Bea Souza", role: "member" },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};
/** An address of about 220 characters, as a model cites a page deep in a site, with its tracking. */
const longUrl = (page: string) =>
  `https://docs.example.com/workspaces/acme/launch-review/2026/q4/${page}?utm_source=agora&utm_medium=agent-reply&utm_campaign=launch-review-q4-2026&ref=atlas-sources&section=summary-and-open-questions`;
/** The review's case: a reply with three links of about 220 characters each, then another message under it. */
const REPLY =
  `Here are the sources for the launch review: the [pricing brief](${longUrl("pricing-brief")}), ` +
  `the [risk register](${longUrl("risk-register")}) and the [support plan](${longUrl("support-plan")}).`;
const message = (seq: number, author: { type: "user" | "agent"; id: string }, payload: Record<string, unknown>) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author,
  payload,
  createdAt: new Date(Date.now() - (10 - seq) * 60_000).toISOString(),
});
const EVENTS = [
  message(1, { type: "user", id: BEA }, { text: "@Atlas which documents should the launch review read?" }),
  message(2, { type: "agent", id: ATLAS }, { text: REPLY, replyToSeq: 1 }),
  message(3, { type: "user", id: BEA }, { text: "Thanks, I'll share them with the team before Friday." }),
];

type Reply = { status: number; body?: unknown };

/**
 * A browser of its own, where Ada, an Owner, is signed in when `routes` says so, an Owner, with the API answered by `routes` (`"GET /api/me"`) and the
 * realtime connection faked: it gets ready at once and sends nothing. A call with no route fails the test.
 */
async function withFakeApi(browser: Browser, routes: Record<string, Reply | Promise<Reply>>) {
  const context = await browser.newContext({ baseURL: stackInfo().webUrl });
  const unscripted: string[] = [];
  await context.addInitScript(() => {
    class FakeEventSource {
      onerror: (() => void) | null = null;
      private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
      constructor() {
        setTimeout(() => {
          for (const listener of this.listeners.get("ready") ?? []) listener(new MessageEvent("ready", { data: "{}" }));
        }, 0);
      }
      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
      }
      close() {
        // It never connected: nothing to close.
      }
    }
    Object.assign(window, { EventSource: FakeEventSource });
  });
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const call = `${request.method()} ${new URL(request.url()).pathname}`;
    const reply = await routes[call];
    if (!reply) {
      unscripted.push(call);
      return route.fulfill({ status: 500 });
    }
    return route.fulfill({
      status: reply.status,
      contentType: "application/json",
      body: reply.body === undefined ? "" : JSON.stringify(reply.body),
    });
  });
  return { context, page: await context.newPage(), unscripted };
}

/** ADR-0126: the sidebar's "Waiting on you" reads it in every area; nothing waits on Ada here. */
const NOTHING_WAITING: Reply = {
  status: 200,
  body: {
    approvals: [],
    agentsWaiting: [],
    failures: [],
    mentions: [],
    updates: [],
    needsYou: 0,
    updatesSinceYouLeft: 0,
  },
};
/** ADR-0135: the sidebar reads the person's direct messages in Work; Ada has none here. */
const NO_DIRECT_MESSAGES: Reply = { status: 200, body: { directMessages: [] } };
/** #1232: Work's shell asks whether the Agora team takes feedback here, for "Send feedback" in the profile menu. */
const FEEDBACK_AVAILABLE: Reply = { status: 200, body: { available: true } };
/** #1351 (ADR-0160): an Owner's shell reads the share of the cycle's credits at each page; Ada's workspace reached none. */
const NO_CREDIT_WARNING: Reply = { status: 200, body: { threshold: null } };
const UNAUTHENTICATED: Reply = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const SIGNED_IN: Reply = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "owner" } } };
/** Ada as a member: an Owner reads every Room (#21), so a 404 to the history reads the Room again instead of ending it. */
const SIGNED_IN_AS_MEMBER: Reply = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };

/** Holds the chunk whose name matches until `release` is called, as a slow network would. */
async function holdChunk(page: Page, name: RegExp) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(name, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

// fails if: the page to sign in downloads Work, the Room, Library, Manage or the parser before the session is known
test("a person without a session who opens / downloads no area and no Markdown parser", async ({ browser }) => {
  const { context, page, unscripted } = await withFakeApi(browser, {
    "GET /api/me": UNAUTHENTICATED,
    // The stack's web is a development build, whose sign-in page asks for people to sign in as (#133).
    "GET /api/auth/people": { status: 200, body: { people: [] } },
  });
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(".js")) scripts.push(new URL(request.url()).pathname);
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await page.waitForLoadState("networkidle");

  expect(scripts.filter((path) => AREA_CHUNK.test(path))).toEqual([]);
  expect(scripts.filter((path) => /\/assets\/index-[\w-]+\.js$/.test(path))).toHaveLength(1);
  expect(unscripted).toEqual([]);
  await context.close();
});

// fails if: an agent's reply opened before the parser arrives moves the conversation when it gets formatted
test("a Room opened before the Markdown parser arrives shows its replies formatted without moving the conversation", async ({
  browser,
}) => {
  const { context, page, unscripted } = await withFakeApi(browser, {
    "GET /api/me": SIGNED_IN,
    "GET /api/rooms": { status: 200, body: { rooms: [ROOM] } },
    // ADR-0086: Work also reads the person's conversations, for the sidebar.
    "GET /api/conversations": { status: 200, body: { conversations: [] } },
    "GET /api/waiting": NOTHING_WAITING,
    // ADR-0135: Work's sidebar reads the person's direct messages; Ada has none.
    "GET /api/direct-messages": NO_DIRECT_MESSAGES,
    "GET /api/feedback": FEEDBACK_AVAILABLE,
    "GET /api/billing/warning": NO_CREDIT_WARNING,
    [`GET /api/rooms/${ROOM.id}`]: { status: 200, body: ROOM_DETAIL },
    [`GET /api/rooms/${ROOM.id}/events`]: { status: 200, body: { events: EVENTS, lastSeq: 3 } },
    [`GET /api/rooms/${ROOM.id}/runs/attention`]: { status: 200, body: { runs: [] } },
    [`POST /api/rooms/${ROOM.id}/read`]: { status: 204 },
    // #666: the runs behind the agent's replies, read for the header of each reply.
    [`GET /api/rooms/${ROOM.id}/replies`]: { status: 200, body: { replies: [] } },
    // The reactions to the messages shown and the ratings of the agent's replies, read once they show; none here.
    [`GET /api/rooms/${ROOM.id}/reactions`]: { status: 200, body: { lastSeq: 3, reactions: [] } },
    [`GET /api/rooms/${ROOM.id}/replies/ratings`]: { status: 200, body: { ratings: [] } },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  // The page's cumulative layout shift, as the Web Vitals count it: every shift not caused by the person. Apart, the
  // shifts of anything in the conversation (#1141): under the page's ceiling, a day moved by its messages still shows.
  await page.addInitScript(() => {
    let total = 0;
    let inConversation = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const value = Reflect.get(entry, "value");
        if (Reflect.get(entry, "hadRecentInput") !== false || typeof value !== "number") continue;
        total += value;
        const sources: unknown[] = Reflect.get(entry, "sources") ?? [];
        const moved = sources.map((source) => Reflect.get(Object(source), "node"));
        const element = (node: unknown) =>
          node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
        if (moved.some((node) => element(node)?.closest('[role="log"]'))) inConversation += value;
      }
      Reflect.set(window, "layoutShift", total);
      Reflect.set(window, "conversationShift", inConversation);
    }).observe({ type: "layout-shift", buffered: true });
  });
  const release = await holdChunk(page, /\/assets\/parse-markdown-[\w-]+\.js$/);
  const eventsRead = page.waitForResponse((response) => response.url().endsWith(`/api/rooms/${ROOM.id}/events`));

  await page.goto(`/rooms/${ROOM.id}`);
  await eventsRead;
  const conversation = page.getByRole("log", { name: "Conversation" });
  await expect(conversation).toBeVisible();
  await page.waitForTimeout(1_500);
  release();
  await expect(conversation.getByRole("link", { name: "support plan" })).toBeVisible();
  await expect(conversation.getByText("Thanks, I'll share them")).toBeVisible();
  // Two frames, so a shift the formatting caused is reported before it is read.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  expect(await page.evaluate(() => Number(Reflect.get(window, "conversationShift") ?? 0))).toBe(0);
  expect(await page.evaluate(() => Number(Reflect.get(window, "layoutShift") ?? 0))).toBeLessThan(0.01);
  expect(unscripted).toEqual([]);
  await context.close();
});

const HISTORY_REFUSALS = [
  {
    answer: "401",
    reply: UNAUTHENTICATED,
    shows: (page: Page) => page.getByRole("heading", { name: "Welcome to Agora" }),
  },
  {
    answer: "404",
    reply: {
      status: 404,
      body: { type: "about:blank", title: "Room not found", status: 404, code: "room_not_found" },
    },
    shows: (page: Page) => page.getByRole("heading", { name: "Room not found" }),
  },
  {
    answer: "500",
    reply: { status: 500 },
    shows: (page: Page) =>
      page
        .getByRole("log", { name: "Conversation" })
        .getByRole("alert")
        .filter({ hasText: "Agora couldn't load this." }),
  },
] as const;
// fails if: the wait for the Markdown parser also holds what an answer to the history means: the Room stays with its
// composer and "Loading messages" while a 401 should sign the person out, a 404 end the Room or a 500 show its alert
// (the 2nd round of the review of #492)
for (const { answer, reply, shows } of HISTORY_REFUSALS) {
  test(`a ${answer} to the history of a Room opened before the Markdown parser arrives is shown at once`, async ({
    browser,
  }) => {
    const { context, page, unscripted } = await withFakeApi(browser, {
      "GET /api/me": SIGNED_IN_AS_MEMBER,
      "GET /api/rooms": { status: 200, body: { rooms: [ROOM] } },
      // ADR-0086: Work also reads the person's conversations, for the sidebar.
      "GET /api/conversations": { status: 200, body: { conversations: [] } },
      "GET /api/waiting": NOTHING_WAITING,
      // ADR-0135: Work's sidebar reads the person's direct messages; Ada has none.
      "GET /api/direct-messages": NO_DIRECT_MESSAGES,
      "GET /api/feedback": FEEDBACK_AVAILABLE,
      [`GET /api/rooms/${ROOM.id}`]: { status: 200, body: ROOM_DETAIL },
      [`GET /api/rooms/${ROOM.id}/events`]: reply,
      [`GET /api/rooms/${ROOM.id}/runs/attention`]: { status: 200, body: { runs: [] } },
      [`POST /api/rooms/${ROOM.id}/read`]: { status: 204 },
      // The stack's web is a development build, whose sign-in page asks for people to sign in as (#133).
      "GET /api/auth/people": { status: 200, body: { people: [] } },
    });
    // Never released: the parser stays on its way for the whole test.
    await holdChunk(page, /\/assets\/parse-markdown-[\w-]+\.js$/);
    const eventsRead = page.waitForResponse((response) => response.url().endsWith(`/api/rooms/${ROOM.id}/events`));

    await page.goto(`/rooms/${ROOM.id}`);
    await eventsRead;

    await expect(shows(page)).toBeVisible();
    if (answer === "500") await expect(shows(page).getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByRole("status", { name: "Loading messages" })).toHaveCount(0);
    expect(unscripted).toEqual([]);
    await context.close();
  });
}

// fails if: going from Work to Manage downloads another area or hides the sidebar, now that Manage comes with Work's
// chunk, in its shell (#474)
test("an Owner going to Manage gets People beside the same sidebar, with no other area to download", async ({
  browser,
}) => {
  const { context, page, unscripted } = await withFakeApi(browser, {
    "GET /api/me": SIGNED_IN,
    "GET /api/rooms": { status: 200, body: { rooms: [] } },
    // ADR-0086: Work also reads the person's conversations, for the sidebar.
    "GET /api/conversations": { status: 200, body: { conversations: [] } },
    "GET /api/waiting": NOTHING_WAITING,
    // ADR-0135: Work's sidebar reads the person's direct messages; Ada has none.
    "GET /api/direct-messages": NO_DIRECT_MESSAGES,
    "GET /api/feedback": FEEDBACK_AVAILABLE,
    "GET /api/billing/warning": NO_CREDIT_WARNING,
    "GET /api/members": { status: 200, body: { members: [], invites: [] } },
    // #647: Work's home reads the agents, for "Create your first agent".
    "GET /api/agents": { status: 200, body: { agents: [], canCreate: true } },
    // ADR-0121: an Owner's shell reads the first run's state; this workspace is past it.
    "GET /api/onboarding": {
      status: 200,
      body: {
        step: "done",
        companyDescription: null,
        companyArea: null,
        teamTemplate: null,
        landingRoomId: null,
        checklist: { dismissed: true, items: [] },
      },
    },
  });
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Sidebar" });
  await expect(sidebar.getByRole("button", { name: "Work" })).toHaveAttribute("aria-haspopup", "menu");
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });

  await openSidebarArea(page, "Manage");

  await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible();
  await expect(sidebar).toBeVisible();
  expect(scripts.filter((path) => AREA_CHUNK.test(path))).toEqual([]);
  expect(unscripted).toEqual([]);
  await context.close();
});

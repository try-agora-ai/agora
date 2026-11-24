import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { changeAgentKnowledge, createAgentKnowing } from "./support/agent-knowledge.ts";
import {
  api,
  bodyOf,
  composer,
  conversation,
  createRoom,
  type Person,
  send,
  syncedSource,
  test,
  tick,
} from "./support/collaboration.ts";
import { FakeModel } from "./support/fake-model.ts";
import { withMemberAddDiagnostics } from "./support/member-diagnostics.ts";
import type { Service } from "./support/processes.ts";
import { startRunWorker, stopRunWorker } from "./support/run-worker.ts";
import { openSidebarPage } from "./support/sidebar.ts";
import { stackInfo } from "./support/stack.ts";

// People, roles and access in the collaboration, from the QA of 2026-10-26: each person in a browser of their own,
// in a Room created by the test. The journeys that QA found broken belong to the issues that fix them (#451, #485,
// #497) and are not here. The file's name sorts after library-na-room.spec.ts, which connects Notion itself:
// Playwright runs the files in name order, on one stack.

/**
 * #758 (ADR-0082): the shared Atlas comes from the demo data knowing nothing, but the Library and permissions journeys,
 * which sort before this file on the same stack, leave it knowing their Collections. This journey needs it as seeded:
 * an agent that brings nothing, chosen by what it does, that keeps nobody out.
 */
async function atlasKnowingNothing(owner: Person) {
  const { agents } = await bodyOf<{ agents: Array<{ name: string; collections: Array<{ name: string }> }> }>(
    await api(owner, "GET", "/agents"),
    200,
  );
  const known = agents.find((agent) => agent.name === "Atlas")?.collections.map((each) => each.name) ?? [];
  if (known.length > 0) await changeAgentKnowledge(owner.page, "Atlas", { remove: known });
}

/** Room settings of the open Room, opened when it is closed. */
async function members(page: Page, section = "People") {
  const panel = page.getByRole("complementary", { name: "Room details" });
  if (!(await panel.isVisible())) await page.getByTitle("Open Room details", { exact: true }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: section, exact: true }).click();
  return panel;
}

async function addPerson(page: Page, email: string) {
  await (await members(page)).getByRole("button", { name: "Add people" }).click();
  const dialog = page.getByRole("region", { name: /^Add people to / });
  await dialog.getByText(email, { exact: true }).click();
  await withMemberAddDiagnostics(
    page,
    async () => {
      await dialog.getByRole("button", { name: "Add 1 member" }).click();
      await expect(dialog).toHaveCount(0);
    },
    () => readFile(stackInfo().apiLogFile, "utf8"),
    async (report) => {
      await test.info().attach("add-people-diagnostics", {
        body: Buffer.from(JSON.stringify(report, null, 2)),
        contentType: "application/json",
      });
    },
  );
}

async function rename(page: Page, name: string) {
  const panel = await members(page, "Settings");
  await panel.getByRole("button", { name: "Rename Room", exact: true }).click();
  await panel.getByRole("textbox", { name: "Room name" }).fill(name);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
}

/** Moves the focus with Tab, as a keyboard user does, until it reaches `target`. */
async function tabTo(page: Page, target: Locator) {
  for (let count = 0; count < 100; count++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

/** What reached the person's Room stream: counters and event types only, never what a message says. */
type Received = { ready: number; before: number; after: number; types: string[]; states: number[] };

declare global {
  interface Window {
    e2eReceived: Omit<Received, "states"> & { streams: EventSource[] };
  }
}

/** The texts the stream counts: one written before the person loses access, one after. */
const BEFORE = "stream-marker-before";
const AFTER = "stream-marker-after";

/** `EventSource.OPEN`: the page's constant, which Node does not have. */
const OPEN = 1;

/** Records, from the next page on, what the person's real SSE connections receive. */
async function recordStream(person: Person) {
  await person.context.addInitScript(
    ({ before, after }) => {
      const received: Window["e2eReceived"] = { ready: 0, before: 0, after: 0, types: [], streams: [] };
      Object.defineProperty(window, "e2eReceived", { value: received });
      const NativeSource = window.EventSource;
      window.EventSource = class extends NativeSource {
        constructor(url: string | URL, init?: EventSourceInit) {
          super(url, init);
          received.streams.push(this);
          for (const type of ["ready", "room.event", "room.ended"]) {
            super.addEventListener(type, (event) => {
              received.types.push(type);
              if (type === "ready") received.ready++;
              if (event.data.includes(before)) received.before++;
              if (event.data.includes(after)) received.after++;
            });
          }
        }
      };
    },
    { before: BEFORE, after: AFTER },
  );
}

function received(page: Page): Promise<Received> {
  return page.evaluate(() => {
    const kept = window.e2eReceived;
    return {
      ready: kept.ready,
      before: kept.before,
      after: kept.after,
      types: kept.types,
      states: kept.streams.map((stream) => stream.readyState),
    };
  });
}

/** Gives `person` access to the Collection whose page is open. */
async function giveAccess(page: Page, collection: string, person: string) {
  await page.getByRole("button", { name: "Give access", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Give access to ${collection}`, exact: true });
  await tick(dialog.getByRole("checkbox", { name: new RegExp(person) }));
  await dialog.getByRole("button", { name: "Give access", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "People with access" }).getByRole("listitem", { name: person, exact: true }),
  ).toBeVisible();
}

// fails if: a person added to a Room cannot write with the admin from another browser, or a rename misses either view
test("new Room members exchange messages and see a live rename", async ({ signIn }) => {
  const admin = await signIn("Igor Santos");
  const member = await signIn("Julia Reis");
  const path = await createRoom(admin.page, "Collaboration");
  await addPerson(admin.page, "julia@northwind.test");
  await member.page.goto(path);
  await expect(composer(member.page)).toBeVisible();
  await send(admin.page, "Before the rename");
  await expect(conversation(member.page).getByText("Before the rename", { exact: true })).toBeVisible();
  await send(member.page, "The member answers");
  await expect(conversation(admin.page).getByText("The member answers", { exact: true })).toBeVisible();
  await expect(member.page.getByRole("button", { name: "Rename Room", exact: true })).toHaveCount(0);
  await expect((await members(member.page)).getByRole("button", { name: "Add people" })).toHaveCount(0);
  await rename(admin.page, "Collaboration renamed");
  for (const person of [admin, member]) {
    await expect(
      person.page.getByRole("heading", { level: 1, name: "Collaboration renamed", exact: true }),
    ).toBeVisible();
    await expect(
      person.page
        .getByRole("list", { name: "Rooms" })
        .getByRole("link", { name: "Collaboration renamed", exact: true }),
    ).toBeVisible();
  }
});

// fails if: a role changed live leaves either browser with stale admin controls, or the last admin can leave
test("admin promotion and demotion update permissions in both open browsers", async ({ signIn }) => {
  const admin = await signIn("Igor Santos");
  const member = await signIn("Julia Reis");
  const path = await createRoom(admin.page, "Roles");
  await addPerson(admin.page, "julia@northwind.test");
  await member.page.goto(path);
  const adminPanel = await members(admin.page);
  const memberPanel = await members(member.page);
  await adminPanel.getByRole("button", { name: "Actions for Igor Santos (you)", exact: true }).click();
  await expect(admin.page.getByRole("menuitem", { name: /^Leave Room/ })).toHaveCount(0);
  await expect(admin.page.getByRole("menuitem", { name: /^Remove admin role/ })).toBeDisabled();
  await admin.page.keyboard.press("Escape");
  await adminPanel.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(adminPanel.getByRole("button", { name: "Leave Room", exact: true })).toBeDisabled();
  await adminPanel.getByRole("button", { name: "People", exact: true }).click();
  await adminPanel.getByRole("button", { name: "Actions for Julia Reis", exact: true }).click();
  await admin.page.getByRole("menuitem", { name: "Make admin", exact: true }).click();
  await expect(memberPanel.getByRole("listitem", { name: "Julia Reis (you)", exact: true })).toContainText("Admin");
  await expect(memberPanel.getByRole("button", { name: "Add people", exact: true })).toBeVisible();
  await memberPanel.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(member.page.getByRole("button", { name: "Rename Room", exact: true })).toBeVisible();
  await memberPanel.getByRole("button", { name: "People", exact: true }).click();
  await adminPanel.getByRole("button", { name: "Actions for Julia Reis", exact: true }).click();
  await admin.page.getByRole("menuitem", { name: "Remove admin role", exact: true }).click();
  await expect(memberPanel.getByRole("listitem", { name: "Julia Reis (you)", exact: true })).toContainText("Member");
  await expect(memberPanel.getByRole("button", { name: "Add people", exact: true })).toHaveCount(0);
  await memberPanel.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(member.page.getByRole("button", { name: "Rename Room", exact: true })).toHaveCount(0);
  const refused = await api(member, "PATCH", path, { eventId: crypto.randomUUID(), name: "Not allowed" });
  expect(refused.status()).toBe(403);
});

// fails if: a person removed with the Room open keeps its conversation, its composer, its stream or what comes after
test("removing a member with the Room open cuts off messages and returns 404", async ({ signIn }) => {
  const admin = await signIn("Igor Santos");
  const member = await signIn("Julia Reis");
  const path = await createRoom(admin.page, "Removal");
  await addPerson(admin.page, "julia@northwind.test");
  await recordStream(member);
  await member.page.goto(path);
  await expect(composer(member.page)).toBeVisible();
  await expect.poll(async () => (await received(member.page)).ready).toBeGreaterThan(0);
  await send(admin.page, BEFORE);
  await expect(conversation(member.page).getByText(BEFORE, { exact: true })).toBeVisible();
  await expect.poll(async () => (await received(member.page)).before).toBe(1);
  await (await members(admin.page)).getByRole("button", { name: "Actions for Julia Reis", exact: true }).click();
  await admin.page.getByRole("menuitem", { name: "Remove from Room", exact: true }).click();
  await admin.page
    .getByRole("alertdialog", { name: "Remove Julia Reis from Removal?", exact: true })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(member.page.getByText("Room not found", { exact: true })).toBeVisible();
  await expect(conversation(member.page)).toHaveCount(0);
  await expect(composer(member.page)).toHaveCount(0);
  await send(admin.page, AFTER);
  expect((await api(member, "GET", `${path}/events`)).status()).toBe(404);
  const stream = await received(member.page);
  expect(stream.types.filter((type) => type === "room.ended")).toEqual(["room.ended"]);
  expect(stream.states).not.toContain(OPEN);
  expect(stream.after).toBe(0);
  await expect(
    member.page.getByRole("list", { name: "Rooms" }).getByRole("link", { name: "Removal", exact: true }),
  ).toHaveCount(0);
});

// fails if: a person of another workspace, or a non-member of the same one, learns the Room's name or acts on it
test("private Rooms stay indistinguishable from missing Rooms across workspaces", async ({ signIn }) => {
  const admin = await signIn("Igor Santos");
  const stranger = await signIn("Carla Dias");
  const colleague = await signIn("Bruno Martins");
  const name = "Private existence";
  const path = await createRoom(admin.page, name);
  const missing = "/rooms/room_0190f5a8-0000-7000-8000-000000000000";
  for (const person of [stranger, colleague]) {
    for (const suffix of ["", "/events", "/candidates", "/collections"]) {
      const hidden = await bodyOf<Record<string, unknown>>(await api(person, "GET", `${path}${suffix}`), 404);
      const absent = await bodyOf<Record<string, unknown>>(await api(person, "GET", `${missing}${suffix}`), 404);
      // The request id and the address name the request, not whether the Room exists.
      expect({ ...hidden, instance: undefined, requestId: undefined }).toEqual({
        ...absent,
        instance: undefined,
        requestId: undefined,
      });
      expect(JSON.stringify(hidden)).not.toContain(name);
    }
    for (const [method, suffix, data] of [
      ["POST", "/join", { eventId: crypto.randomUUID() }],
      ["POST", "/messages", { eventId: crypto.randomUUID(), text: "Refused" }],
      ["PATCH", "", { eventId: crypto.randomUUID(), name: "Not allowed" }],
    ] as const) {
      expect((await api(person, method, `${path}${suffix}`, data)).status()).toBe(404);
    }
    await person.page.goto(path);
    await expect(person.page.getByText("Room not found", { exact: true })).toBeVisible();
    await expect(person.page.getByText(name, { exact: true })).toHaveCount(0);
    await expect(conversation(person.page)).toHaveCount(0);
  }
});

// fails if: an invite takes the wrong identity, joins without confirming, skips General, or works a second time
test("an Owner invites a person who accepts by keyboard and joins General as a Member", async ({ signIn }) => {
  const previousOwner = await signIn("Carla Dias");
  const invited = await signIn("Davi Rocha");
  const owner = await signIn("Helena Prado");
  const wrongPerson = await signIn("Julia Reis");
  type Me = { user: { id: string }; workspace: { role: string } | null };
  const me = await bodyOf<Me>(await api(invited, "GET", "/me"), 200);
  // Davi, of the sample data, leaves his workspace through the real API to become someone Northwind can invite.
  expect((await api(previousOwner, "DELETE", `/members/${me.user.id}`)).status()).toBe(204);
  await owner.page.goto("/manage/members");
  await owner.page.getByRole("button", { name: "Invite people", exact: true }).click();
  const dialog = owner.page.getByRole("dialog", { name: "Invite people", exact: true });
  const emails = dialog.getByRole("textbox", { name: "Emails", exact: true });
  await expect(emails).toBeFocused();
  await emails.pressSequentially("davi@globex.test");
  await emails.press("Enter");
  await tabTo(owner.page, dialog.getByRole("button", { name: "Send 1 invite", exact: true }));
  await owner.page.keyboard.press("Enter");
  const share = owner.page.getByRole("dialog", { name: "Share the invite link", exact: true });
  const link = await share.getByRole("textbox", { name: "Invite link for davi@globex.test", exact: true }).inputValue();
  await share.getByRole("button", { name: "Done", exact: true }).click();
  await wrongPerson.page.goto(link);
  await expect(
    wrongPerson.page.getByRole("heading", { name: "This invite is for another email", exact: true }),
  ).toBeVisible();
  await expect(wrongPerson.page.getByRole("button", { name: "Join workspace", exact: true })).toHaveCount(0);
  await invited.page.goto(link);
  // Leaving the workspace ended Davi's sessions: the invite goes on once he signs in again.
  const signInAgain = invited.page.getByRole("button", { name: /^Davi Rocha/ });
  await expect(signInAgain).toBeVisible();
  await tabTo(invited.page, signInAgain);
  await invited.page.keyboard.press("Enter");
  await expect(invited.page.getByRole("heading", { name: "Northwind", exact: true })).toBeVisible();
  expect((await bodyOf<Me>(await api(invited, "GET", "/me"), 200)).workspace).toBeNull();
  await tabTo(invited.page, invited.page.getByRole("button", { name: "Join workspace", exact: true }));
  await invited.page.keyboard.press("Enter");
  await expect(invited.page.getByRole("navigation", { name: "Sidebar" })).toContainText("Northwind");
  expect((await bodyOf<Me>(await api(invited, "GET", "/me"), 200)).workspace?.role).toBe("member");
  await openSidebarPage(invited.page, "Work", "General");
  await expect(composer(invited.page)).toBeVisible();
  await owner.page.goto("/");
  await openSidebarPage(owner.page, "Work", "General");
  await send(invited.page, "Hello from the invite");
  await expect(conversation(owner.page).getByText("Hello from the invite", { exact: true })).toBeVisible();
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  const reuse = await bodyOf<{ code: string }>(await api(invited, "POST", "/invites/accept", { token }), 409);
  expect(reuse.code).toBe("invite_accepted");
});

// fails if: a missing grant lets a person in, Request access does not confirm, a suspension lets events through, or
// giving the grant back does not bring the collaboration back
test("missing Collection access blocks entry and suspension cuts an open Room until the grant returns", async ({
  signIn,
}) => {
  const model = new FakeModel();
  let worker: Service | undefined;
  const reply = Promise.withResolvers<void>();
  try {
    const owner = await signIn("Helena Prado");
    const admin = await signIn("Igor Santos");
    const member = await signIn("Julia Reis");
    const name = `Restricted ${crypto.randomUUID().slice(0, 8)}`;
    await syncedSource(owner.page, "Notion", "Handbook");
    await owner.page.goto("/library/collections");
    await owner.page.getByRole("button", { name: "Create Collection", exact: true }).click();
    await owner.page.getByRole("button", { name: "Expand Notion", exact: true }).click();
    await tick(owner.page.getByRole("checkbox", { name: "Handbook", exact: true }));
    await owner.page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    // #931: Restricted, so only the access given below lets the Room read it.
    await owner.page.getByRole("combobox", { name: "Audience", exact: true }).selectOption("Restricted");
    await owner.page.getByRole("button", { name: "Create collection", exact: true }).click();
    await expect(owner.page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
    await giveAccess(owner.page, name, "Igor Santos");
    await giveAccess(owner.page, name, "Julia Reis");
    const path = await createRoom(admin.page, "Suspension");
    // #1343: the journey proves access, not the natural conversation (#1328). Once Julia is suspended Igor is alone,
    // and a line of his would call an agent uncalled, whose run outlives this test's worker and takes the script of
    // the next journey's fake model.
    expect((await api(admin, "PUT", `${path}/turn-taking`, { turnTaking: "called_only" })).status()).toBe(200);
    await addPerson(admin.page, "julia@northwind.test");
    // #758 (ADR-0082): the Room requires the Collection once an agent that knows it is in it.
    const keeper = { name: `Keeper ${name.slice(-8)}`, description: `Knows ${name}.` };
    await createAgentKnowing(owner.page, keeper.name, keeper.description, [name]);
    await atlasKnowingNothing(owner);
    // The Owner goes back to the Collection's page, where the journey later takes Julia's access.
    await owner.page.goto("/library/collections");
    await owner.page.getByRole("button", { name, exact: true }).click();
    await expect(owner.page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
    await (await members(admin.page, "Agents")).getByRole("button", { name: "Add agent", exact: true }).click();
    const keepers = admin.page.getByRole("region", { name: "Add agents to Suspension", exact: true });
    // An agent that brings Collections shows what it brings.
    await keepers.getByText(`Brings ${name}`, { exact: true }).click();
    await keepers.getByRole("button", { name: "Add 1 agent", exact: true }).click();
    await expect(keepers).toHaveCount(0);

    await (await members(admin.page)).getByRole("button", { name: "Add people", exact: true }).click();
    const people = admin.page.getByRole("region", { name: /^Add people to / });
    const blocked = people
      .getByRole("listitem")
      .filter({ has: admin.page.getByRole("checkbox", { name: /Bruno Martins/ }) });
    await expect(blocked.getByRole("checkbox")).toBeDisabled();
    await expect(blocked).toContainText(`Missing access · ${name}`);
    await tabTo(admin.page, blocked.getByRole("button", { name: "Request access", exact: true }));
    await admin.page.keyboard.press("Enter");
    await expect(blocked.getByRole("button", { name: "Requested", exact: true })).toBeDisabled();
    await expect(people.getByText(/^We emailed the Owners\./)).toBeVisible();
    // The focus stays in the step after the request (#421): Esc closes the panel.
    await admin.page.keyboard.press("Escape");
    await expect(people).toHaveCount(0);

    worker = await startRunWorker(await model.start());
    model.willAnswer({ kind: "reply", text: "The agent's held reply", after: reply.promise });
    await (await members(admin.page, "Agents")).getByRole("button", { name: "Add agent", exact: true }).click();
    const agents = admin.page.getByRole("region", { name: /^Add agents to / });
    await agents.getByText("Summarizes what the Room agreed on.", { exact: true }).click();
    await agents.getByRole("button", { name: "Add 1 agent", exact: true }).click();
    await expect(agents).toHaveCount(0);
    await recordStream(member);
    await member.page.goto(path);
    await expect.poll(async () => (await received(member.page)).ready).toBeGreaterThan(0);
    await send(admin.page, BEFORE);
    await expect(conversation(member.page).getByText(BEFORE, { exact: true })).toBeVisible();
    await expect.poll(async () => (await received(member.page)).before).toBe(1);
    await composer(admin.page).pressSequentially("@Atl");
    await admin.page
      .getByRole("listbox", { name: "Mention", exact: true })
      .getByRole("option", { name: /^Atlas/ })
      .click();
    await composer(admin.page).pressSequentially(" hold this reply");
    await composer(admin.page).press("Enter");
    await model.requestArrived(1);

    await owner.page
      .getByRole("list", { name: "People with access" })
      .getByRole("listitem", { name: "Julia Reis", exact: true })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await owner.page
      .getByRole("alertdialog", { name: "Remove Julia Reis's access?", exact: true })
      .getByRole("button", { name: "Remove access", exact: true })
      .click();
    await expect(member.page.getByRole("heading", { name: "No access", exact: true })).toBeVisible();
    await expect(conversation(member.page)).toHaveCount(0);
    await expect(composer(member.page)).toHaveCount(0);
    await expect((await members(admin.page)).getByRole("listitem", { name: "Julia Reis", exact: true })).toContainText(
      "Suspended",
    );
    await send(admin.page, AFTER);
    reply.resolve();
    await expect(conversation(admin.page).getByText("The agent's held reply", { exact: true })).toBeVisible();
    expect((await api(member, "GET", `${path}/events`)).status()).toBe(404);
    const stream = await received(member.page);
    expect(stream.after).toBe(0);
    expect(stream.types.filter((type) => type === "room.ended")).toEqual(["room.ended"]);
    expect(stream.states).not.toContain(OPEN);

    await giveAccess(owner.page, name, "Julia Reis");
    await expect(conversation(admin.page).getByText("Julia Reis is back", { exact: true })).toBeVisible();
    // Coming back to the tab reads the list of Rooms again, as after any change of membership.
    const reread = member.page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rooms");
    await member.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await reread;
    await expect(composer(member.page)).toBeVisible();
    await send(member.page, "Back in the Room");
    await expect(conversation(admin.page).getByText("Back in the Room", { exact: true })).toBeVisible();
  } finally {
    reply.resolve();
    if (worker) await stopRunWorker(worker);
    await model.stop();
  }
});

// fails if: a keyboard user cannot create a Room, add a person or write through named controls, or the conversation
// is not announced politely
test("two people create and join a shared Room using only the keyboard controls", async ({ signIn }) => {
  const admin = await signIn("Igor Santos");
  const member = await signIn("Julia Reis");
  await tabTo(
    admin.page,
    admin.page.getByRole("navigation", { name: "Sidebar" }).getByRole("button", { name: "New Room" }),
  );
  await admin.page.keyboard.press("Enter");
  const dialog = admin.page.getByRole("dialog", { name: "New room", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
  await admin.page.keyboard.type("Keyboard collaboration");
  await tabTo(admin.page, dialog.getByRole("button", { name: "Create room", exact: true }));
  await admin.page.keyboard.press("Enter");
  await expect(
    admin.page.getByRole("heading", { level: 1, name: "Keyboard collaboration", exact: true }),
  ).toBeVisible();
  const path = new URL(admin.page.url()).pathname;
  await expect(composer(admin.page)).toBeFocused();
  await tabTo(admin.page, admin.page.getByTitle("Open Room details", { exact: true }));
  await admin.page.keyboard.press("Enter");
  await tabTo(
    admin.page,
    admin.page
      .getByRole("complementary", { name: "Room details", exact: true })
      .getByRole("button", { name: "Add people", exact: true }),
  );
  await admin.page.keyboard.press("Enter");
  const people = admin.page.getByRole("region", { name: /^Add people to / });
  const checkbox = people.getByRole("checkbox", { name: /Julia Reis/ });
  await expect(checkbox).toBeVisible();
  await tabTo(admin.page, checkbox);
  await admin.page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  await tabTo(admin.page, people.getByRole("button", { name: "Add 1 member", exact: true }));
  await admin.page.keyboard.press("Enter");
  await expect(people).toHaveCount(0);
  await member.page.goto(path);
  await expect(composer(member.page)).toBeFocused();
  await member.page.keyboard.type("Written by keyboard");
  await member.page.keyboard.press("Enter");
  await expect(conversation(admin.page).getByText("Written by keyboard", { exact: true })).toBeVisible();
  // The accessibility tree the browser hands to a screen reader: the log speaks politely, the composer has its name.
  const session = await admin.context.newCDPSession(admin.page);
  try {
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    const log = nodes.find((node) => node.role?.value === "log" && node.name?.value === "Conversation");
    expect(log?.properties?.some((property) => property.name === "live" && property.value.value === "polite")).toBe(
      true,
    );
    // ARIA 1.2: Message keeps its native textbox role while suggesting mentions.
    const named = nodes.filter((node) => node.name?.value === "Message").map((node) => node.role?.value);
    expect(named.some((role) => role === "textbox")).toBe(true);
  } finally {
    await session.detach();
  }
});

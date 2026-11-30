import { expect, type Page } from "@playwright/test";
import { RoomEventsResponse } from "../packages/contracts/src/index.ts";
import { ActionsRuntime } from "./support/actions-runtime.ts";
import { api, bodyOf, composer, conversation, messages, type Person, test } from "./support/collaboration.ts";
import { connectLinear, linearConnected } from "./support/linear-tool.ts";
import { stackInfo } from "./support/stack.ts";

// #442: the walkthrough of epic #437, archiving and restoring a Room, on the real stack. Its name sorts after
// tools-and-agents.spec.ts: it uses the Linear Tool that journey gives Atlas for the Action desk, for an approval left
// pending, and connects it only when run alone. It restores the Action desk at the end and archives only a Room of its
// own besides, so nothing after it starts from an archived Room.

const runtime = new ActionsRuntime();
const model = runtime.model;

test.beforeAll(() => runtime.start());
test.afterAll(() => runtime.close());

const cards = (page: Page) => page.getByRole("article", { name: "Atlas approval request", exact: true });
const roomLink = (page: Page, list: "Rooms" | "Archived", path: string) =>
  page.getByRole("list", { name: list }).locator(`a[href="${path}"]`);
const requestArticle = (page: Page, text: string) =>
  conversation(page)
    .locator("article[data-seq]")
    .filter({ has: page.getByTestId("message-text").filter({ hasText: text }) });

/** Mentions Atlas through the mention list, as a person does, and sends `text`. */
async function askAtlas(page: Page, text: string) {
  await composer(page).pressSequentially("@Atlas");
  await page
    .getByRole("listbox", { name: "Mention" })
    .getByRole("option", { name: /^Atlas/ })
    .click();
  await composer(page).pressSequentially(` ${text}`);
  await composer(page).press("Enter");
  await expect(messages(page).filter({ hasText: text })).toHaveCount(1);
}

async function events(person: Person, path: string) {
  const response = await api(person, "GET", `${path}/events`);
  expect(response.status()).toBe(200);
  return RoomEventsResponse.parse(await response.json()).events;
}

/** The last state of each run of the Room, in the order the runs were asked for. */
function latestRunStates(log: Awaited<ReturnType<typeof events>>) {
  const states = new Map<string, string>();
  for (const event of log)
    if (event.type === "run.state_changed") states.set(event.payload.runId, event.payload.status);
  return [...states.values()];
}

/** The runs asked for after the message with `text`; the history is read as a window, so it compares by seq. */
function runsAskedAfter(log: Awaited<ReturnType<typeof events>>, text: string) {
  const message = log.find((event) => event.type === "message.posted" && event.payload.text.includes(text));
  if (!message) throw new Error(`The message "${text}" is missing from the Room's history`);
  return log.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.status === "queued" && event.seq > message.seq
      ? [event.payload.runId]
      : [],
  );
}

/** The issues the fake Linear created, whoever asked. */
async function creations() {
  const response = await fetch(stackInfo().toolServer.callsUrl);
  expect(response.status).toBe(200);
  const calls: Array<{ operation: string }> = await response.json();
  return calls.filter((call) => call.operation === "create_issue").length;
}

const REQUEST = "Create the archive check issue in ENG.";
const WORKING = "Sum up the open issues in ENG.";
const STEER = "Then list the open issues in ENG.";
const HELD = "An answer that never reaches the Room.";
const DRAFT = "Should we wait for the release?";

test("the five steps of archiving and restoring a Room", async ({ signIn }) => {
  const owner = await signIn("Helena Prado");
  if (!(await linearConnected(owner))) await connectLinear(owner);
  const ana = await signIn("Ana Souza");
  const bruno = await signIn("Bruno Martins");
  const { rooms } = await bodyOf<{ rooms: Array<{ id: string; name: string }> }>(await api(ana, "GET", "/rooms"), 200);
  const room = rooms.find((each) => each.name === "Action desk");
  if (!room) throw new Error("Action desk is missing from the demo data");
  const path = `/rooms/${room.id}`;
  await Promise.all([ana.page.goto(path), bruno.page.goto(path)]);
  const created = await creations();

  // fails if: archiving leaves a working run or the pending approval alive, a message the working run had not read
  // yet comes back as a run in the archived Room, the approved write reaches Linear, or the line of the archive does
  // not say who archived and what was canceled.
  await test.step("1. Ana archives the Room with a run waiting for approval and one at work", async () => {
    // A run waiting for a decision frees Atlas: the next request works, held. ADR-0122: the one after it steers that
    // run instead of queueing; archive-room-stopping-runs.int.test.ts covers a queued run leaving the queue.
    model.willAnswer(
      { kind: "tool_call", name: "linear_northwind__create_issue", args: { title: "Archive check", team: "ENG" } },
      { kind: "reply", text: HELD, after: runtime.hold().opened },
    );
    await askAtlas(ana.page, REQUEST);
    await expect(cards(ana.page).last()).toHaveAttribute("data-state", "pending");
    // Only once the run has paused does the next request get a run of its own; before that, it would steer this one.
    await expect.poll(async () => latestRunStates(await events(ana, path)).at(-1)).toBe("awaiting_approval");
    await askAtlas(ana.page, WORKING);
    // #873: one line for the run waiting for its approval, and this one, at work, out of the message that asked.
    await expect(
      ana.page
        .getByRole("status", { name: "Agents working" })
        .locator("[data-run]")
        .filter({ hasNotText: "is awaiting approval" }),
    ).toHaveCount(1);
    await askAtlas(ana.page, STEER);
    await expect(requestArticle(ana.page, STEER).getByText("Queued", { exact: true })).toHaveCount(0);
    expect(runsAskedAfter(await events(ana, path), STEER)).toEqual([]);
    await composer(bruno.page).fill(DRAFT);

    await ana.page.getByTitle("Open Room details", { exact: true }).click();
    await ana.page
      .getByRole("complementary", { name: "Room details" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await ana.page
      .getByRole("complementary", { name: "Room details" })
      .getByRole("button", { name: "Archive Room", exact: true })
      .click();
    const dialog = ana.page.getByRole("alertdialog", { name: "Archive Action desk?" });
    await dialog.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    for (const person of [ana, bruno]) {
      await expect(
        conversation(person.page).getByText("Ana Souza archived the Room · 2 runs and 1 approval canceled"),
      ).toBeVisible();
    }
    // The runs that worked end once the worker hears the stop, and the unread steer gets no run in the archived Room.
    const ending = async () => {
      const log = await events(ana, path);
      const request = log.findLast((event) => event.type === "approval.requested");
      const asked = log.flatMap((event) =>
        event.type === "run.state_changed" && event.payload.status === "queued" ? [event.payload.runId] : [],
      );
      const last = new Map(
        log.flatMap((event) =>
          event.type === "run.state_changed" ? [[event.payload.runId, event.payload] as const] : [],
        ),
      );
      return {
        approvalCancelled: log.some(
          (event) =>
            event.type === "approval.cancelled" &&
            request?.type === "approval.requested" &&
            event.payload.approvalId === request.payload.approvalId,
        ),
        runs: asked.slice(-2).map((runId) => {
          const run = last.get(runId);
          return run?.status === "cancelled" ? run.reason : run?.status;
        }),
      };
    };
    await expect.poll(ending).toEqual({ approvalCancelled: true, runs: ["stopped", "stopped"] });
    expect(runsAskedAfter(await events(ana, path), STEER)).toEqual([]);
    expect(await creations()).toBe(created);
  });

  // fails if: the Room stays among the members' Rooms, or a member writes, mentions or approves in it.
  await test.step("2. the Room moves to Archived for every member, and Bruno reads it without writing", async () => {
    for (const person of [ana, bruno]) {
      await expect(roomLink(person.page, "Rooms", path)).toHaveCount(0);
      await person.page.getByRole("button", { name: "Archived Rooms", exact: true }).click();
      await expect(roomLink(person.page, "Archived", path)).toBeVisible();
      await person.page.getByRole("button", { name: "Archived Rooms", exact: true }).click();
    }
    const band = bruno.page.getByRole("region", { name: "Archived" });
    await expect(band).toContainText("This Room is read-only. Nothing in it was deleted.");
    await expect(band.getByRole("button", { name: "Restore Room" })).toHaveCount(0);
    await expect(band.getByRole("textbox", { name: "Your unsent message" })).toHaveValue(DRAFT);
    await expect(composer(bruno.page)).toHaveCount(0);
    await expect(cards(bruno.page).getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await expect(messages(bruno.page).filter({ hasText: REQUEST })).toHaveCount(1);
    const written = await api(bruno, "POST", `${path}/messages`, { eventId: crypto.randomUUID(), text: "@Atlas hi" });
    expect(written.status()).toBe(409);
    expect((await written.json()).code).toBe("room_archived");
  });

  // fails if: the Owner cannot archive, from All rooms, a Room they are not in.
  await test.step("3. the Owner archives another Room, one they are not in, from All rooms", async () => {
    const name = `Old launch ${crypto.randomUUID().slice(0, 8)}`;
    await bodyOf(await api(ana, "POST", "/rooms", { name }), 201);
    await owner.page.goto("/manage/rooms");
    await owner.page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    await owner.page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const dialog = owner.page.getByRole("alertdialog", { name: `Archive ${name}?` });
    await dialog.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const row = owner.page
      .getByRole("list", { name: "Rooms of the workspace" })
      .getByRole("listitem")
      .filter({ hasText: name });
    await expect(row.getByText("Archived", { exact: true })).toBeVisible();
    await expect(row.getByText("Member", { exact: true })).toHaveCount(0);
  });

  // fails if: the General offers Archive Room, or the API archives it.
  await test.step("4. the General offers no Archive Room, and the API refuses it", async () => {
    const { rooms: ownRooms } = await bodyOf<{ rooms: Array<{ id: string; name: string }> }>(
      await api(owner, "GET", "/rooms"),
      200,
    );
    const general = ownRooms.find((each) => each.name === "General");
    if (!general) throw new Error("The General is missing from the demo data");
    await owner.page.goto(`/rooms/${general.id}`);
    await owner.page.getByTitle("Open Room details", { exact: true }).click();
    const panel = owner.page.getByRole("complementary", { name: "Room details" });
    await panel.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "Leave and archive" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Archive Room" })).toHaveCount(0);
    const refused = await api(owner, "POST", `/rooms/${general.id}/archive`, { eventId: crypto.randomUUID() });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe("default_room_not_archivable");
  });

  // fails if: the restore does not bring the Room back to every member's Rooms with the whole conversation, or its
  // line is missing.
  await test.step("5. Ana restores the Room, and it comes back to everyone with the whole conversation", async () => {
    await ana.page
      .getByRole("region", { name: "Archived" })
      .getByRole("button", { name: "Restore Room", exact: true })
      .click();
    for (const person of [ana, bruno]) {
      await expect(composer(person.page)).toBeVisible();
      await expect(conversation(person.page).getByText("Ana Souza restored the Room")).toBeVisible();
      await expect(roomLink(person.page, "Rooms", path)).toBeVisible();
      for (const text of [REQUEST, WORKING, STEER])
        await expect(messages(person.page).filter({ hasText: text })).toHaveCount(1);
      await expect(messages(person.page).filter({ hasText: HELD })).toHaveCount(0);
    }
  });
});

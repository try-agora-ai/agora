import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Mailer } from "../../ports/mailer.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { lockWaiters } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf } from "../../testing/runs.ts";
import { linearTool, toolServerFor } from "../../testing/tools.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent } from "../agents/index.ts";
import { setWorkspacePlan } from "../billing/index.ts";
import { removeMember } from "../identity/index.ts";
import { classifyToolOperations } from "../library/index.ts";
import { addRoomAgent, listRooms, postMessage } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns, retryRun } from "../runs/index.ts";
import { createWorkspaceWithOnboarding } from "./onboarding.ts";
import { sweepOnboarding } from "./onboarding-sweep.ts";

// #1414 (ADR-0174): the lifecycle emails to the Owners, once per workspace, kind and Owner, and the activation signals,
// once per workspace, by the run worker's sweep.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const zoe = { subject: "google-zoe", email: "zoe@initech.test", name: "Zoe" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const TOKEN = "lin_api_onboarding";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const START = new Date("2027-01-10T09:00:00.000Z");
const TRIAL_END = new Date("2027-02-09T09:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const after = (ms: number) => new Date(START.getTime() + ms);

function movableDeps(overrides: Parameters<typeof makeTestDeps>[0] = {}) {
  let now = START;
  const deps = makeTestDeps({ clock: { now: () => now }, ...overrides });
  return { deps, moveTo: (at: Date) => (now = at) };
}

/** `account` signs up and creates a workspace on the web, as its Owner: the workspace starts on the Trial. */
async function ownerOf(deps: TestDeps, account: typeof ada, name: string): Promise<AuthContext> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

/**
 * Atlas in the workspace's default Room; the function it answers asks Atlas and has the Run answered. With `failFirst`,
 * the first Run fails and its retry ("Try again") is the one answered.
 */
async function atlasIn(deps: TestDeps, owner: AuthContext) {
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.value.id });
  if (!added.ok) throw new Error(added.error.code);
  /** `answerAt` runs once the Run works, before its answer: the test moves the clock to when it is answered. */
  type AskOptions = { routine?: boolean; failFirst?: boolean; answerAt?: () => void };
  const ask = async (asker: AuthContext, { routine = false, failFirst = false, answerAt }: AskOptions = {}) => {
    const text = "@Atlas sum it up";
    const message = await postMessage(deps, asker, {
      roomId: room.id,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, agent.value.id),
      ...(routine && { routine: { id: randomUUID(), name: "Daily summary" } }),
    });
    if (!message.ok) throw new Error(message.error.code);
    const [queued] = await queueRuns(deps, asker, {
      roomId: room.id,
      triggerSeq: message.value.event.seq,
      agentIds: [agent.value.id],
    });
    if (!queued) throw new Error("no run was queued");
    let runId = queued.runId;
    if (failFirst) {
      await changeRunState(deps, asker, { runId, status: "working" });
      await changeRunState(deps, asker, { runId, status: "failed", outcome: "model_unavailable" });
      const retried = await retryRun(deps, asker, { roomId: room.id, runId });
      if (!retried.ok) throw new Error(retried.error.code);
      runId = retried.value.runId;
    }
    const working = await changeRunState(deps, asker, { runId, status: "working" });
    if (!working.ok) throw new Error(working.error.code);
    answerAt?.();
    const posted = await postRunReply(deps, asker, { runId, text: "Done." });
    if (!posted.ok) throw new Error(posted.error.code);
  };
  return Object.assign(ask, { roomId: room.id });
}

const sent = (deps: TestDeps) => deps.mailer.sent.map((email) => [email.to, email.kind]);

// fails if: the welcome does not reach each workspace's Owner, reaches someone who is not an Owner, or goes out twice
// when the sweep runs twice
it("each workspace's Owners get the welcome once, however many times the sweep runs", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  await personIn(deps, acme.workspaceId, bea, "member");
  moveTo(after(60_000));
  await ownerOf(deps, linus, "Globex");

  moveTo(after(5 * 60_000));
  const first = await sweepOnboarding(deps);
  const second = await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([
    ["ada@acme.test", "welcome"],
    ["linus@globex.test", "welcome"],
  ]);
  expect(first.emails).toEqual([
    { kind: "welcome", outcome: "sent" },
    { kind: "welcome", outcome: "sent" },
  ]);
  expect(second.emails).toEqual([]);
  expect(deps.mailer.sent[0]?.subject).toBe("Welcome to Ágora: Acme is ready");
  expect(deps.mailer.sent[0]?.text).toBe(
    [
      "Acme is ready, and its free Trial has started: it ends on February 9, 2027.",
      "Your agents are in General. Mention one there with a first task, and it answers in the Room.",
      "Invite the people you work with from People, so they can work with the agents too.",
    ].join("\n"),
  );
});

// fails if: two sweeps at the same time race past the claim and send the welcome twice
it("three sweeps at the same time send the welcome once", async () => {
  const { deps } = movableDeps();
  await ownerOf(deps, ada, "Acme");

  const results = await Promise.all([sweepOnboarding(deps), sweepOnboarding(deps), sweepOnboarding(deps)]);

  expect(sent(deps)).toEqual([["ada@acme.test", "welcome"]]);
  expect(results.flatMap((result) => result.emails)).toEqual([{ kind: "welcome", outcome: "sent" }]);
});

// fails if: a sweep that comes late (a deploy, a worker down) still sends a welcome days after the workspace was
// created, or a workspace not created on the web (no Trial, no onboarding) gets lifecycle emails
it("a late sweep sends no welcome, and a workspace not created on the web gets none", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  await atlasIn(deps, acme).then((ask) => ask(acme));
  await ownerOfNewWorkspace(deps, linus, "Globex");

  moveTo(after(2 * DAY));
  await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([]);
});

// fails if: the first-task nudge goes to a workspace whose person already got an answer, or a Routine's answered Run
// counts as a person's first task
it("a day without an answer to a person, the Owners are nudged to ask a first task; a Routine's Run does not count", async () => {
  const { deps, moveTo } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  moveTo(after(60_000));
  const globex = await ownerOf(deps, linus, "Globex");
  moveTo(after(2 * 60_000));
  const initech = await ownerOf(deps, zoe, "Initech");
  await atlasIn(deps, globex).then((ask) => ask(globex));
  await atlasIn(deps, initech).then((ask) => ask(initech, { routine: true }));
  await sweepOnboarding(deps);
  deps.mailer.sent.length = 0;

  moveTo(after(DAY - 60_000));
  await sweepOnboarding(deps);
  moveTo(after(DAY + HOUR));
  await sweepOnboarding(deps);
  await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([
    ["ada@acme.test", "first_task_nudge"],
    ["zoe@initech.test", "first_task_nudge"],
  ]);
});

// fails if: the invite nudge goes to a workspace that already has a second person, or before the third day
it("on the third day alone, the Owner is nudged to invite; a workspace with a second person is not", async () => {
  const { deps, moveTo } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  const globex = await ownerOf(deps, linus, "Globex");
  await personIn(deps, globex.workspaceId, bea, "member");

  moveTo(after(3 * DAY - 60_000));
  await sweepOnboarding(deps);
  deps.mailer.sent.length = 0;
  moveTo(after(3 * DAY));
  await sweepOnboarding(deps);
  await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([["ada@acme.test", "invite_nudge"]]);
  expect(deps.mailer.sent[0]?.subject).toBe("Invite the people you work with to Acme");
});

// fails if: a Trial email goes out twice, out of its window, or to a workspace that already left the Trial
it("the Trial's end is emailed 5 days and 1 day before and when it ended, once each, and not after a plan was set", async () => {
  const { deps, moveTo } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  const globex = await ownerOf(deps, linus, "Globex");
  await setWorkspacePlan(deps, globex, { plan: "starter", actor: "operator:test" });
  const trialEmails = () => sent(deps).filter(([, kind]) => kind?.startsWith("trial_"));

  for (const at of [
    TRIAL_END.getTime() - 5 * DAY - HOUR,
    TRIAL_END.getTime() - 5 * DAY,
    TRIAL_END.getTime() - 2 * DAY,
    TRIAL_END.getTime() - DAY,
    TRIAL_END.getTime() - HOUR,
    TRIAL_END.getTime(),
    TRIAL_END.getTime() + DAY,
  ]) {
    moveTo(new Date(at));
    await sweepOnboarding(deps);
  }

  expect(trialEmails()).toEqual([
    ["ada@acme.test", "trial_ending_5_days"],
    ["ada@acme.test", "trial_ending_1_day"],
    ["ada@acme.test", "trial_ended"],
  ]);
  expect(deps.mailer.sent.find((email) => email.kind === "trial_ended")?.text).toBe(
    [
      "Acme's free Trial ended on February 9, 2027.",
      "Agents don't start new requests until there is a plan.",
      "An Owner picks a plan in Manage → Billing.",
    ].join("\n"),
  );
});

// fails if: without an email provider the email is retried at each sweep, or not recorded as not sent
it("without an email provider the email is recorded as not sent, and not tried again", async () => {
  const { deps } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  // The provider missing, as the run worker without RESEND_API_KEY.
  const none: Mailer = { send: async () => "not_sent" };
  const noProvider = { ...deps, mailer: none };

  const first = await sweepOnboarding(noProvider);
  const second = await sweepOnboarding(noProvider);

  expect(first.emails).toEqual([{ kind: "welcome", outcome: "not_sent" }]);
  expect(second.emails).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "lifecycle email").map((line) => line.outcome)).toEqual([
    "not_sent",
  ]);
});

// fails if: an email the provider refused is sent again at the next sweep, or not recorded as failed
it("an email the provider refused is recorded as failed, and not sent again", async () => {
  const { deps } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  deps.mailer.failNext(new Error("refused"));

  const first = await sweepOnboarding(deps);
  const second = await sweepOnboarding(deps);

  expect(first.emails).toEqual([{ kind: "welcome", outcome: "failed" }]);
  expect(second.emails).toEqual([]);
  expect(sent(deps)).toEqual([]);
});

// fails if: the first value is signalled twice, for a Routine's Run, for another workspace, or without its time since
// the workspace was created
it("the first value is signalled once per workspace, with the seconds since it was created", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const globex = await ownerOf(deps, linus, "Globex");
  const askAcme = await atlasIn(deps, acme);
  const askGlobex = await atlasIn(deps, globex);

  moveTo(after(4 * 60_000));
  await askGlobex(globex, { routine: true });
  const routineOnly = await sweepOnboarding(deps);
  moveTo(after(7 * 60_000));
  await askAcme(acme);
  const first = await sweepOnboarding(deps);
  moveTo(after(9 * 60_000));
  await askAcme(acme);
  const second = await sweepOnboarding(deps);

  expect(routineOnly.firstValues).toEqual([]);
  expect(first.firstValues).toEqual([{ seconds: 420 }]);
  expect(second.firstValues).toEqual([]);
});

// fails if: "activated" is signalled before the rule holds, twice, or with a name, an email or a text in its line
it("activated is signalled once, when 5 answered Runs on 2 days and a second person hold", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const bob = await personIn(deps, acme.workspaceId, bea, "member");
  const ask = await atlasIn(deps, acme);
  await joinRoom(deps, bob.headers, ask.roomId);

  for (const at of [HOUR, 2 * HOUR, 3 * HOUR, DAY + HOUR]) {
    moveTo(after(at));
    await ask(acme);
  }
  const four = await sweepOnboarding(deps);
  moveTo(after(DAY + 2 * HOUR));
  await ask(acme);
  const alone = await sweepOnboarding(deps);
  moveTo(after(DAY + 3 * HOUR));
  await ask(bob.auth);
  const results = [await sweepOnboarding(deps), await sweepOnboarding(deps)];

  expect([four.activated, alone.activated, ...results.map((result) => result.activated)]).toEqual([0, 0, 1, 0]);
  const signals = deps.logger.lines.filter((line) => String(line.msg).startsWith("onboarding "));
  expect(signals.map((line) => Object.keys(line).filter((key) => !["level", "time", "msg"].includes(key)))).toEqual([
    ["workspaceId", "secondsSinceCreated"],
    ["workspaceId"],
  ]);
  expect(JSON.stringify(signals)).not.toMatch(/Acme|ada@|Ada|sum it up/);
});

// fails if: the emails are kept once per workspace instead of once per Owner, so a second Owner, or one who became an
// Owner later in the window, never gets theirs, or an Owner gets the same email twice
it("each Owner gets each email once: an Owner added within the window gets it, the others not again", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  await personIn(deps, acme.workspaceId, cid, "owner");

  await sweepOnboarding(deps);
  moveTo(after(2 * HOUR));
  await personIn(deps, acme.workspaceId, dan, "owner");
  const later = await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([
    ["ada@acme.test", "welcome"],
    ["cid@acme.test", "welcome"],
    ["dan@acme.test", "welcome"],
  ]);
  expect(later.emails).toEqual([{ kind: "welcome", outcome: "sent" }]);
});

// fails if: a Run answered only on its retry ("Try again") counts as a person's answered Run, for the first value or
// for the first-task nudge
it("a Run answered only on its retry is not a first value, and the first-task nudge still goes out", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  await atlasIn(deps, acme).then((ask) => ask(acme, { failFirst: true }));

  const first = await sweepOnboarding(deps);
  moveTo(after(DAY + HOUR));
  await sweepOnboarding(deps);

  expect(first.firstValues).toEqual([]);
  expect(sent(deps)).toEqual([
    ["ada@acme.test", "welcome"],
    ["ada@acme.test", "first_task_nudge"],
  ]);
});

// fails if: a Tool whose operations are all off counts as a usable source of "activated"
it("alone, a Tool whose operations are all off does not activate; one operation turned on does", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const { deps, moveTo } = movableDeps({ toolServer: toolServerFor(linear) });
  const acme = await ownerOf(deps, ada, "Acme");
  const toolId = await linearTool(deps, acme, linear, { token: TOKEN });
  const off = ["list_issues", "get_issue", "create_issue"].map((name) => ({ name, access: "off" as const }));
  const classified = await classifyToolOperations(deps, acme, { toolId, operations: off });
  if (!classified.ok) throw new Error(classified.error.code);
  const ask = await atlasIn(deps, acme);
  for (const at of [HOUR, 2 * HOUR, 3 * HOUR, DAY + HOUR, DAY + 2 * HOUR]) {
    moveTo(after(at));
    await ask(acme);
  }

  const allOff = await sweepOnboarding(deps);
  const on = await classifyToolOperations(deps, acme, {
    toolId,
    operations: [{ name: "list_issues", access: "read" }],
  });
  if (!on.ok) throw new Error(on.error.code);
  const oneOn = await sweepOnboarding(deps);

  expect([allOff.activated, oneOn.activated]).toEqual([0, 1]);
});

// fails if: the cut of the answered Runs comes before the filter of who asked, so Runs of Routines hide a person's
// answered Run from the first value (and let the first-task nudge go out)
it("Runs of Routines before a person's do not hide the person's first value, however many pages they fill", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const ask = await atlasIn(deps, acme);
  for (const at of [60_000, 2 * 60_000, 3 * 60_000, 4 * 60_000, 5 * 60_000]) {
    moveTo(after(at));
    await ask(acme, { routine: true });
  }
  moveTo(after(6 * 60_000));
  await ask(acme);

  const swept = await sweepOnboarding(deps, { runsPerPage: 2 });

  expect(swept.firstValues).toEqual([{ seconds: 360 }]);
});

// fails if: the counts reach the recorder only at the end of the sweep, so a workspace that fails later loses the ones
// already written, whose marks keep them from being found again
it("each email reaches the recorder as soon as it is written, before the next workspace is swept", async () => {
  const { deps } = movableDeps();
  await ownerOf(deps, ada, "Acme");
  await ownerOf(deps, linus, "Globex");
  const sentWhenRecorded: number[] = [];

  await sweepOnboarding(deps, {
    recorder: {
      email: () => sentWhenRecorded.push(deps.mailer.sent.length),
      firstValue: () => undefined,
      activated: () => undefined,
    },
  });

  expect(sentWhenRecorded).toEqual([1, 2]);
});

// fails if: a source connected after the first 7 days activates a workspace that had no source within them
it("a usable Tool connected on the eighth day does not activate a workspace alone in its first 7 days", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const { deps, moveTo } = movableDeps({ toolServer: toolServerFor(linear) });
  const acme = await ownerOf(deps, ada, "Acme");
  const ask = await atlasIn(deps, acme);
  for (const at of [HOUR, 2 * HOUR, 3 * HOUR, DAY + HOUR, DAY + 2 * HOUR]) {
    moveTo(after(at));
    await ask(acme);
  }
  await sweepOnboarding(deps);

  moveTo(after(7 * DAY + HOUR));
  await linearTool(deps, acme, linear, { token: TOKEN, read: ["list_issues"] });
  const eighthDay = await sweepOnboarding(deps);

  expect(eighthDay.activated).toBe(0);
});

// fails if: a member who was removed still counts as a second person, and the Owner left alone gets no invite nudge
it("an Owner whose only teammate was removed is nudged to invite on the third day", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const bob = await personIn(deps, acme.workspaceId, bea, "member");
  moveTo(after(DAY));
  const removed = await removeMember(deps, acme, { userId: bob.auth.userId }, async () => undefined);
  if (!removed.ok) throw new Error(removed.error.code);

  moveTo(after(3 * DAY));
  await sweepOnboarding(deps);

  expect(sent(deps)).toEqual([["ada@acme.test", "invite_nudge"]]);
});

// fails if: the Owners are read once for every email, so one removed while an earlier email was sending still gets theirs
it("an Owner removed while another Owner's email is sending gets no email", async () => {
  const { deps } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const cidOwner = await personIn(deps, acme.workspaceId, cid, "owner");
  const removingMailer = {
    send: async (email: Parameters<typeof deps.mailer.send>[0]) => {
      if (email.to === "ada@acme.test") {
        const removed = await removeMember(deps, acme, { userId: cidOwner.auth.userId }, async () => undefined);
        if (!removed.ok) throw new Error(removed.error.code);
      }
      return deps.mailer.send(email);
    },
  };

  await sweepOnboarding({ ...deps, mailer: removingMailer });

  expect(sent(deps)).toEqual([["ada@acme.test", "welcome"]]);
});

// fails if: the source is read only as it is when "activated" is decided, so a Tool usable within the 7 days stops
// counting when the fifth Run, asked on the seventh day, is answered in the day after them
it("a Tool usable within the 7 days still activates when the fifth Run asked in them is answered on the eighth day", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const { deps, moveTo } = movableDeps({ toolServer: toolServerFor(linear) });
  const acme = await ownerOf(deps, ada, "Acme");
  await linearTool(deps, acme, linear, { token: TOKEN, read: ["list_issues"] });
  const ask = await atlasIn(deps, acme);
  for (const at of [HOUR, 2 * HOUR, 3 * HOUR, DAY + HOUR]) {
    moveTo(after(at));
    await ask(acme);
  }
  moveTo(after(7 * DAY - HOUR));
  const seventhDay = await sweepOnboarding(deps);

  await ask(acme, { answerAt: () => moveTo(after(7 * DAY + HOUR)) });
  const eighthDay = await sweepOnboarding(deps);

  expect([seventhDay.activated, eighthDay.activated]).toEqual([0, 1]);
});

// fails if: the Owner is checked and the email claimed in two steps, so a removal committed between them still lets the
// email go to someone no longer in the workspace
it("an Owner whose removal is committing while their email is claimed gets no email", async () => {
  const { deps } = movableDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const cidOwner = await personIn(deps, acme.workspaceId, cid, "owner");
  const removal = await testWorker().db.$client.connect();
  let swept = false;
  let committed: Promise<void> | undefined;
  // Once Ada's email is claimed, a removal of Cid starts as `removeMember` makes it (the workspace row first, ADR-0026,
  // then the member's) and commits once Cid's claim waits on it, or once the sweep ended without waiting.
  const removingMailer = {
    send: async (email: Parameters<typeof deps.mailer.send>[0]) => {
      if (email.to === "ada@acme.test" && committed === undefined) {
        await removal.query("begin");
        await removal.query("select id from workspace where id = $1 for no key update", [acme.workspaceId]);
        await removal.query(
          "update workspace_member set status = 'removed', removed_at = now() where workspace_id = $1 and user_id = $2",
          [acme.workspaceId, cidOwner.auth.userId],
        );
        committed = (async () => {
          await expect
            .poll(async () => swept || (await lockWaiters()) >= 1, { timeout: 5_000, interval: 10 })
            .toBe(true);
          await removal.query("commit");
        })();
      }
      return deps.mailer.send(email);
    },
  };
  try {
    await sweepOnboarding({ ...deps, mailer: removingMailer });
    swept = true;
    await committed;
  } finally {
    removal.release();
  }

  expect(sent(deps)).toEqual([["ada@acme.test", "welcome"]]);
});

// fails if: the source is checked against the time the sweep started, so a sweep that started within a workspace's 7
// days but reads its source after them marks a Tool connected on the eighth day as seen within them
it("a Tool connected after the 7 days while the sweep was busy with another workspace is not seen within them", async () => {
  const server = await startFakeLinearMcpServer(TOKEN);
  linear = server;
  const { deps, moveTo } = movableDeps({ toolServer: toolServerFor(server) });
  await ownerOf(deps, ada, "Acme");
  const globexCreated = START.getTime() + 18 * DAY + 1_000;
  moveTo(new Date(globexCreated));
  const globex = await ownerOf(deps, linus, "Globex");
  const ask = await atlasIn(deps, globex);
  for (const at of [HOUR, 2 * HOUR, 3 * HOUR, DAY + HOUR, DAY + 2 * HOUR]) {
    moveTo(new Date(globexCreated + at));
    await ask(globex);
  }
  // Acme, swept first (the oldest), is 5 days from its Trial's end: its email is where the 7 days of Globex run out.
  moveTo(new Date(globexCreated + 7 * DAY - 1_000));
  const slowMailer = {
    send: async (email: Parameters<typeof deps.mailer.send>[0]) => {
      if (email.kind === "trial_ending_5_days" && email.to === "ada@acme.test") {
        moveTo(new Date(globexCreated + 7 * DAY + 1_000));
        await linearTool(deps, globex, server, { token: TOKEN, read: ["list_issues"] });
      }
      return deps.mailer.send(email);
    },
  };

  const swept = await sweepOnboarding({ ...deps, mailer: slowMailer });

  expect(sent(deps).filter(([, kind]) => kind === "trial_ending_5_days")).toEqual([
    ["ada@acme.test", "trial_ending_5_days"],
  ]);
  expect(swept.activated).toBe(0);
});

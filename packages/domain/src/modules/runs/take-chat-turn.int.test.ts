import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ChatTurnLauncher } from "../../ports/chat-turn-launcher.ts";
import type { TurnJudge } from "../../ports/turn-judge.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeTurnJudge } from "../../testing/fakes/turn-judge.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgents } from "../../testing/runs.ts";
import { type BillingEnforcement, setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
import { changeRoomTurnTaking, postMessage, removeRoomAgent } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { takeChatTurn } from "./take-chat-turn.ts";

// #1328 (ADR-0117): in a Room's chat, a person's message that @mentions no agent asks the Run Worker for the turn of
// its agents; the turn decides with `decideTurn` whether one answers, and queues that agent's run as a mention would.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const eve = { subject: "google-eve", email: "eve@globex.test", name: "Eve" };

/** A chat-turn launcher that keeps what it was asked. */
function recordingChatTurns() {
  const launched: Array<{ workspaceId: string; roomId: string; seq: number }> = [];
  const launcher: ChatTurnLauncher = {
    async launch(input) {
      launched.push({ ...input });
    },
    async close() {
      // Nothing to close: it holds no connection.
    },
  };
  return { launcher, launched };
}

/** A Room with Atlas and Nova, Ada its Owner and admin, and Bea a member: two people. */
async function chatWithTwoAgents<J extends TurnJudge>(judge: J, maxQueued = 5, billing?: BillingEnforcement) {
  const chatTurns = recordingChatTurns();
  const deps = makeTestDeps({
    turnJudge: judge,
    chatTurns: chatTurns.launcher,
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: maxQueued },
    ...(billing && { billing }),
  });
  const { owner, roomId, agentIds } = await roomWithAgents(deps, ada, ["Atlas", "Nova"]);
  const person = await memberOfRoom(deps, owner, roomId, bea);
  const [atlas, nova] = agentIds;
  if (atlas === undefined || nova === undefined) throw new Error("no agents");
  const say = async (text: string, by: AuthContext = owner, mentions: string[] = []) => {
    const posted = await postMessageAndRequestRuns(deps, by, {
      roomId,
      eventId: randomUUID(),
      text,
      mentions: mentions.map((id) => ({ type: "agent" as const, id })),
      mentionSpans: mentions.map((id) => ({ type: "agent" as const, id, start: 0, end: 1 })),
    });
    if (!posted.ok) throw new Error(posted.error.code);
    return posted.value.event.seq;
  };
  const turn = (seq: number, workspaceId = owner.workspaceId) => takeChatTurn(deps, { workspaceId, roomId, seq });
  return { deps, owner, person, roomId, atlas, nova, say, turn, judge, launched: chatTurns.launched };
}

// fails if: a message with no mention does not ask for the turn, or one that mentions an agent asks for it too (its
// mention already called the agent, at no delay)
it("asks for the turn of a person's message that mentions no agent, and only of such a message", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge());
  const before = scene.launched.length;

  const plain = await scene.say("does anyone know when the launch is?", scene.person);
  await scene.say("when is the launch?", scene.person, [scene.atlas]);

  expect(scene.launched.slice(before)).toEqual([
    { workspaceId: scene.owner.workspaceId, roomId: scene.roomId, seq: plain },
  ]);
});

// fails if: the judge's choice does not get a run for that agent alone, answering the message, requested by its author
it("queues and launches the run of the agent the judge chose, with the message as its trigger", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "agent_expertise" }));
  const seq = await scene.say("I need a query with the churn per month", scene.person);
  const launchedBefore = scene.deps.runLauncher.launched.length;

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 1 });
  const launched = scene.deps.runLauncher.launched.slice(launchedBefore);
  expect(launched.map(({ agentId, requestedBy }) => ({ agentId, requestedBy }))).toEqual([
    { agentId: scene.nova, requestedBy: scene.person.userId },
  ]);
  // The judge read the agents with their descriptions, the two people and the conversation's last line.
  expect(scene.judge.calls[0]).toMatchObject({
    channel: "text",
    people: expect.arrayContaining(["Ada", "Bea"]),
    mustAnswer: false,
  });
  // Both agents, each with its description; their order is the Room's, which a test's fixed clock leaves to the ids.
  expect(scene.judge.calls[0]?.agents.map((agent) => agent.name).toSorted()).toEqual(["Atlas", "Nova"]);
  expect(scene.judge.calls[0]?.agents.every((agent) => agent.description.length > 0)).toBe(true);
  expect(scene.judge.calls[0]?.lines.at(-1)).toEqual({
    speaker: "Bea",
    text: "I need a query with the churn per month",
  });
  const decided = scene.deps.logger.lines.filter((line) => line.msg === "turn decided");
  expect(decided.map(({ channel, action, reason, via }) => `${channel}:${action}:${reason}:${via}`).toSorted()).toEqual(
    ["text:silent:floor_taken:judge", "text:speak:agent_expertise:judge"],
  );
  // The reason goes to the log; what was said and who said it do not.
  expect(JSON.stringify(decided)).not.toMatch(/churn|Bea|Ada|Atlas|Nova/);
});

// fails if: a turn taken again (a retried step) asks the judge again or queues a second run for the message
it("takes a message's turn once: taken again, it finds the run and decides nothing", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_the_group" }));
  const seq = await scene.say("does anyone know when the launch is?", scene.person);

  await scene.turn(seq);
  const again = await scene.turn(seq);

  expect(again).toEqual({ status: "skipped", reason: "already_taken" });
  expect(scene.judge.calls).toHaveLength(1);
});

// fails if: a line between people gets an agent's run
it("queues nothing for a message the judge says is between people", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" }));
  const seq = await scene.say("the beach was empty, it was great", scene.person);
  const launchedBefore = scene.deps.runLauncher.launched.length;

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
  expect(scene.deps.runLauncher.launched.length).toBe(launchedBefore);
});

// fails if: the Room's switch "called_only" lets an agent in uncalled, or asks the judge for nothing
it("with the Room switched to 'called_only', no agent enters uncalled and the judge is not asked", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge());
  const switched = await changeRoomTurnTaking(scene.deps, scene.owner, {
    roomId: scene.roomId,
    turnTaking: "called_only",
  });
  expect(switched).toEqual({ ok: true, value: { turnTaking: "called_only" } });
  const seq = await scene.say("does anyone know when the launch is?", scene.person);

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
  expect(scene.judge.calls).toEqual([]);
});

// fails if: a member who is not an admin switches the Room, or one outside the Room learns it exists
it("only an admin of the Room switches it; a person of another workspace gets not found", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge());
  const { auth: outsider } = await ownerOfNewWorkspace(scene.deps, eve);

  const byMember = await changeRoomTurnTaking(scene.deps, scene.person, {
    roomId: scene.roomId,
    turnTaking: "called_only",
  });
  const byOutsider = await changeRoomTurnTaking(scene.deps, outsider, {
    roomId: scene.roomId,
    turnTaking: "called_only",
  });

  expect(byMember).toEqual({ ok: false, error: { code: "not_room_admin" } });
  expect(byOutsider).toEqual({ ok: false, error: { code: "room_not_found" } });
});

// fails if: a turn asked with another workspace's id reads this Room's message
it("decides nothing for a Room of another workspace", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge());
  const { auth: outsider } = await ownerOfNewWorkspace(scene.deps, eve);
  const seq = await scene.say("does anyone know when the launch is?", scene.person);

  expect(await scene.turn(seq, outsider.workspaceId)).toEqual({ status: "skipped", reason: "not_a_room" });
  expect(scene.judge.calls).toEqual([]);
});

/** A judge that names `agent`, after doing `meanwhile` while it "thinks": what a person does during its seconds. */
function judgeThatWaits(agent: string) {
  let meanwhile: () => Promise<void> = async () => undefined;
  const judge: TurnJudge = {
    model: "fake-slow-judge",
    async judge() {
      await meanwhile();
      return { agents: [agent], reason: "to_the_group" };
    },
  };
  return { judge, whileJudging: (act: () => Promise<void>) => (meanwhile = act) };
}

// fails if: an agent removed from the Room while the judge answered still gets a run (review of #1328)
it("queues nothing for an agent removed from the Room while the judge was deciding", async () => {
  const slow = judgeThatWaits("Nova");
  const scene = await chatWithTwoAgents(slow.judge);
  const seq = await scene.say("does anyone know the churn of October?", scene.person);
  slow.whileJudging(async () => {
    const removed = await removeRoomAgent(scene.deps, scene.owner, {
      roomId: scene.roomId,
      eventId: randomUUID(),
      agentId: scene.nova,
    });
    if (!removed.ok) throw new Error(removed.error.code);
  });

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
});

// fails if: a Room switched to "only when called" while the judge answered still gets an uncalled run
it("queues nothing when the Room was switched to 'called_only' while the judge was deciding", async () => {
  const slow = judgeThatWaits("Nova");
  const scene = await chatWithTwoAgents(slow.judge);
  const seq = await scene.say("does anyone know the churn of October?", scene.person);
  slow.whileJudging(async () => {
    await changeRoomTurnTaking(scene.deps, scene.owner, { roomId: scene.roomId, turnTaking: "called_only" });
  });

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
});

// fails if: the chat's turn queues past the cap of requests waiting that a mention has (#383)
it("queues nothing for an agent that already has as many requests waiting as a mention may", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "to_the_group" }), 1);
  // Nova already has one request waiting, the cap here.
  await scene.say("please pull the leads of October", scene.person, [scene.nova]);
  const seq = await scene.say("does anyone know the churn of October?", scene.person);

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
});

// fails if: a request to be quiet falls out of what the chat's turn reads in a busy Room, within its hour
it("keeps an agent asked to be quiet out after more than a page of messages, within the hour", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "to_the_group" }));
  await scene.say("Nova, be quiet for now please", scene.person);
  // More than the 200 messages of a page, all within the hour.
  for (let index = 0; index < 210; index += 1) {
    const posted = await postMessage(scene.deps, scene.owner, {
      roomId: scene.roomId,
      eventId: randomUUID(),
      text: `note ${index}`,
    });
    if (!posted.ok) throw new Error(posted.error.code);
  }
  const seq = await scene.say("does anyone know the churn of October?", scene.person);

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 0 });
  const decided = scene.deps.logger.lines.filter((line) => line.msg === "turn decided");
  expect(decided.map(({ reason }) => reason).toSorted()).toEqual(["silenced", "to_the_group"]);
});

// fails if: in "only when called", an agent called by name in the chat (without an @mention) gets no run
it("in a Room switched to 'called_only', still queues the run of an agent called by name", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge());
  await changeRoomTurnTaking(scene.deps, scene.owner, { roomId: scene.roomId, turnTaking: "called_only" });
  const seq = await scene.say("Nova, when does the campaign go out?", scene.person);
  const launchedBefore = scene.deps.runLauncher.launched.length;

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 1 });
  expect(scene.deps.runLauncher.launched.slice(launchedBefore).map(({ agentId }) => agentId)).toEqual([scene.nova]);
  expect(scene.judge.calls).toEqual([]);
});

// fails if: in "only when called", a request by name with no pause the judge says is to the agent gets no run (#1354)
it("in a Room switched to 'called_only', queues the run of an agent named without a pause, as the judge reads it", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "to_an_agent" }));
  await changeRoomTurnTaking(scene.deps, scene.owner, { roomId: scene.roomId, turnTaking: "called_only" });
  const seq = await scene.say("Nova me manda o resumo da campanha", scene.person);
  const launchedBefore = scene.deps.runLauncher.launched.length;

  expect(await scene.turn(seq)).toEqual({ status: "decided", runs: 1 });
  expect(scene.deps.runLauncher.launched.slice(launchedBefore).map(({ agentId }) => agentId)).toEqual([scene.nova]);
  expect(scene.judge.calls).toHaveLength(1);
});

// #1338: the chat's judge is a usage event of the workspace, once per call, never with what was said.
const CANARY = "canary-2b8e-churn";

// fails if: the chat's judge writes no usage event, the event or a log line carries the message, or another workspace
// sees it
it("records one usage event per call of the chat's judge, without what was said", async () => {
  const scene = await chatWithTwoAgents(new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" }));
  const other = await ownerOfNewWorkspace(scene.deps, { subject: "google-cy", email: "cy@initech.test", name: "Cy" });

  await scene.turn(await scene.say(`the ${CANARY} numbers look fine to me`, scene.person));

  expect(await usageCostBySource(scene.deps, scene.owner, { since: new Date(0) })).toEqual([
    { source: "turn_judge", events: 1, costMicroUsd: 110, millicredits: 33 },
  ]);
  expect(await usageCostBySource(scene.deps, other.auth, { since: new Date(0) })).toEqual([]);
  expect(JSON.stringify(scene.deps.logger.lines)).not.toContain(CANARY);
});

// fails if: a workspace out of credits with the switch on still pays the chat's judge, or an agent enters uncalled
it("out of credits with the switch on, the chat's judge pauses and no agent enters uncalled", async () => {
  const judge = new FakeTurnJudge();
  const scene = await chatWithTwoAgents(judge, 5, { enforcement: "on", runReserveMillicredits: 5_000 });
  await setWorkspacePlan(scene.deps, scene.owner, { plan: "enterprise", actor: "operator:test" });

  const taken = await scene.turn(await scene.say("I need a query with the churn per month", scene.person));

  expect({ taken, judged: judge.calls.length }).toEqual({ taken: { status: "decided", runs: 0 }, judged: 0 });
});

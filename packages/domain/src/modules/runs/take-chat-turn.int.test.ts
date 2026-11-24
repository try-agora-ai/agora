import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ChatTurnLauncher } from "../../ports/chat-turn-launcher.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeTurnJudge } from "../../testing/fakes/turn-judge.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgents } from "../../testing/runs.ts";
import { changeRoomTurnTaking } from "../rooms/index.ts";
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
async function chatWithTwoAgents(judge = new FakeTurnJudge()) {
  const chatTurns = recordingChatTurns();
  const deps = makeTestDeps({ turnJudge: judge, chatTurns: chatTurns.launcher });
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
  const scene = await chatWithTwoAgents();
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
  const scene = await chatWithTwoAgents();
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
  const scene = await chatWithTwoAgents();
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
  const scene = await chatWithTwoAgents();
  const { auth: outsider } = await ownerOfNewWorkspace(scene.deps, eve);
  const seq = await scene.say("does anyone know when the launch is?", scene.person);

  expect(await scene.turn(seq, outsider.workspaceId)).toEqual({ status: "skipped", reason: "not_a_room" });
  expect(scene.judge.calls).toEqual([]);
});

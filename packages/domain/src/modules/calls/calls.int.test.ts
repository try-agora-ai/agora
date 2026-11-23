import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { MeetingBot, MeetingBotEvent } from "../../ports/meeting-bot.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { receiveMeetingBotEvent } from "./receive-bot-event.ts";
import { startCall } from "./start-call.ts";

/** A meeting bot that answers each join with the next bot reference and does nothing else. */
function fakeMeetingBot(): MeetingBot & { joined: string[] } {
  let next = 0;
  const joined: string[] = [];
  return {
    joined,
    async join() {
      next += 1;
      const botRef = `bot_${next}`;
      joined.push(botRef);
      return { botRef };
    },
    leave: async () => undefined,
    forget: async () => undefined,
    state: async () => null,
    playAudio: async () => undefined,
    sendChat: async () => undefined,
    readWebhook: () => null,
  };
}

const sessions = {
  watch: async () => undefined,
  tellLine: async () => undefined,
  tellSpeechEnded: async () => undefined,
  tellEnded: async () => undefined,
};
const callsWith = (meetingBot: MeetingBot) => ({ meetingBot, webhookUrl: "http://api.test/hook", sessions });

const line = (botRef: string, text: string): MeetingBotEvent => ({
  kind: "utterance",
  botRef,
  key: `${botRef}:${text}`,
  speaker: { name: "Ada", ref: "p1" },
  text,
  startedAt: 1,
  durationMs: 1000,
});

const callLines = async (deps: ReturnType<typeof makeTestDeps>, workspaceId: string, roomId: string) =>
  (await listEvents(deps.db, { workspaceId }, { roomId, after: 0, limit: 100 })).flatMap((event) =>
    event.type === "call.utterance" ? [event.payload.text] : [],
  );

// fails if: a webhook of one workspace's bot writes in another workspace, or a line is written twice or after the end
it("a bot's lines go only to its own call's Room, once, and only while the call is active", async () => {
  const meetingBot = fakeMeetingBot();
  const deps = makeTestDeps({ calls: callsWith(meetingBot) });
  const first = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const other = await roomWithAgent(deps, { subject: "bea", email: "bea@other.test", name: "Bea" });
  const call = await startCall(deps, first.owner, {
    roomId: first.roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [first.agentId],
    eventId: randomUUID(),
  });
  expect(call.ok).toBe(true);
  expect(meetingBot.joined).toEqual(["bot_1"]);

  await receiveMeetingBotEvent(deps, { kind: "state", botRef: "bot_1", state: "in_call" });
  const written = await receiveMeetingBotEvent(deps, line("bot_1", "Atlas, what is the deadline?"));
  expect(written?.workspaceId).toBe(first.owner.workspaceId);
  expect(await receiveMeetingBotEvent(deps, line("bot_1", "Atlas, what is the deadline?"))).toBeNull();
  expect(await receiveMeetingBotEvent(deps, line("bot_unknown", "hello"))).toBeNull();

  expect(await callLines(deps, first.owner.workspaceId, first.roomId)).toEqual(["Atlas, what is the deadline?"]);
  expect(await callLines(deps, other.owner.workspaceId, other.roomId)).toEqual([]);

  // Every bot left: the call ends by itself, and a late line is not written.
  await receiveMeetingBotEvent(deps, { kind: "state", botRef: "bot_1", state: "left" });
  expect(await receiveMeetingBotEvent(deps, line("bot_1", "late line"))).toBeNull();
  expect(await callLines(deps, first.owner.workspaceId, first.roomId)).toEqual(["Atlas, what is the deadline?"]);
});

// fails if: someone of another workspace starts a call in a Room that is not theirs
it("a Room of another workspace is not found", async () => {
  const deps = makeTestDeps({ calls: callsWith(fakeMeetingBot()) });
  const first = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const other = await roomWithAgent(deps, { subject: "bea", email: "bea@other.test", name: "Bea" });
  const outsider = await startCall(deps, other.owner, {
    roomId: first.roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [first.agentId],
    eventId: randomUUID(),
  });
  expect(outsider).toEqual({ ok: false, error: { code: "room_not_found" } });
});

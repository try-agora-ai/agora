import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonLogger } from "@agora/domain/logger";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createGateway, type GatewayTimes } from "./gateway.ts";
import { MeetingJoinError } from "./ports/meeting-browser.ts";
import { assignment, FakeAgoraApi, FakeCallChannel, FakeMeetingBrowser } from "./testing/fakes.ts";

// #1243 (ADR-0144): the gateway attends one meeting against fakes of the API, the meeting's browser and the call's
// room: the states it tells, the notice, the audio both ways, and every way it leaves.

let profileRoot = "";
beforeEach(async () => {
  profileRoot = await mkdtemp(join(tmpdir(), "gateway-test-"));
});
afterEach(async () => {
  await rm(profileRoot, { recursive: true, force: true });
});

const TIMES: GatewayTimes = { lobbyMs: 600_000, maxMs: 60_000, reportMs: 5, aloneMs: 60_000 };
const pcm = (...samples: number[]) => ({ samples: Int16Array.from(samples), sampleRate: 48_000 });

function scene(times: Partial<GatewayTimes> = {}) {
  const api = new FakeAgoraApi();
  const browser = new FakeMeetingBrowser();
  const channel = new FakeCallChannel();
  const lines: string[] = [];
  const gateway = createGateway({
    api,
    browser,
    channel,
    logger: createJsonLogger({ write: (line) => void lines.push(line) }),
    now: () => Date.now(),
    times: { ...TIMES, ...times },
    profileRoot,
  });
  return { api, browser, channel, gateway, lines };
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

// fails if: the gateway does not tell the notice, carries audio one way only, or tells the room about itself
it("joins, sends the notice, and carries the meeting into the room and the agents into the meeting", async () => {
  const { api, browser, channel, gateway } = scene();
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  await api.told("in_call");

  expect(browser.joins).toEqual([
    {
      url: "https://meet.google.com/abc-defg-hij",
      name: "Atlas (Ágora IA)",
      profileDir: expect.stringContaining(profileRoot),
      lobbyMs: 600_000,
    },
  ]);
  expect(channel.joins).toEqual([{ url: "wss://media.test", token: "token:meeting@call_01" }]);
  await vi.waitFor(() =>
    expect(meeting.chats).toEqual(['Hi, I\'m Atlas. To have me leave, write "leave" in this chat.']),
  );

  meeting.listener.audio(pcm(1, 2, 3));
  channel.agentSays("agent_01", pcm(4, 5));
  meeting.people([
    { name: "Atlas (Ágora IA)", self: true },
    { name: "Ada", self: false },
  ]);
  meeting.listener.speaking({ name: "Ada", speaking: true });
  expect(channel.published).toEqual([pcm(1, 2, 3)]);
  expect(meeting.played).toEqual([{ source: "agent_01", audio: pcm(4, 5) }]);
  expect(channel.messages.map(({ at: _, ...rest }) => rest)).toEqual([
    { type: "participants", names: ["Ada"] },
    { type: "speaking", name: "Ada", speaking: true },
  ]);

  meeting.finish();
  await attending;
  expect(api.states()).toEqual(["joining", "in_call", "left"]);
  expect(meeting.closed).toBe(true);
  expect(channel.left).toBe(true);
  expect(await exists(browser.joins[0]?.profileDir ?? "")).toBe(false);
});

// fails if: a refusal is told as anything but `denied`, or the profile of the refused meeting is kept
it("tells a refusal as denied, and deletes the meeting's profile", async () => {
  const { api, browser, channel, gateway } = scene();
  browser.admission = { kind: "refuse", error: new MeetingJoinError("denied", "denied") };

  await gateway.attend(assignment(), new AbortController().signal);

  expect(api.states()).toEqual(["joining", "denied"]);
  expect(channel.left).toBe(true);
  expect(await exists(browser.joins[0]?.profileDir ?? "")).toBe(false);
});

// fails if: the lobby is not told, or a gateway at the door does not go when the API asks it to
it("tells the lobby, and leaves the door when the API asks it to", async () => {
  const { api, browser, gateway } = scene();
  browser.admission = { kind: "lobby" };
  const attending = gateway.attend(assignment(), new AbortController().signal);
  await api.told("lobby");

  api.leaving.add("call_01");
  await attending;

  expect(api.states()).toEqual(["joining", "lobby", "left"]);
});

// fails if: the host keeps the guest at the door past the lobby's time, or that wait is told as anything but denied
it("tells denied once the host kept the guest at the door past the lobby's time", async () => {
  const { api, browser, gateway } = scene({ lobbyMs: 30 });
  browser.admission = { kind: "lobby" };

  await gateway.attend(assignment(), new AbortController().signal);

  expect(api.states()).toEqual(["joining", "lobby", "denied"]);
});

// fails if: a guest let in after the lobby's time stays, says the notice, or is told as anything but denied
it("drops a guest let in after the lobby's time, with no notice, and tells denied", async () => {
  const { api, browser, channel, gateway } = scene({ lobbyMs: 30 });
  browser.admission = { kind: "late" };

  await gateway.attend(assignment(), new AbortController().signal);

  expect(api.states()).toEqual(["joining", "lobby", "denied"]);
  expect(browser.meeting?.chats).toEqual([]);
  expect(browser.meeting?.closed).toBe(true);
  expect(channel.published).toEqual([]);
});

// fails if: "leave" in the chat does not take the gateway out
it("leaves when someone writes leave in the chat", async () => {
  const { api, browser, gateway } = scene();
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  await api.told("in_call");

  meeting.listener.chat("Atlas, leave");
  await attending;

  expect(api.states()).toEqual(["joining", "in_call", "left"]);
  expect(meeting.closed).toBe(true);
});

// fails if: the gateway stays in a meeting with only bots, or leaves while a person is still there
it("leaves once only bots stayed for a while, not while a person is there", async () => {
  const { api, browser, gateway } = scene({ aloneMs: 30 });
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  meeting.people([
    { name: "Atlas (Ágora IA)", self: true },
    { name: "Ada", self: false },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(meeting.closed).toBe(false);

  meeting.people([
    { name: "Atlas (Ágora IA)", self: true },
    { name: "Otter.ai", self: false },
  ]);
  await attending;

  expect(api.states()).toEqual(["joining", "in_call", "left"]);
});

// fails if: a meeting is attended past the longest a meeting is attended
it("leaves at the longest a meeting is attended", async () => {
  const { api, browser, gateway } = scene({ maxMs: 40 });
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();

  await attending;

  expect(meeting.closed).toBe(true);
  expect(api.states()).toEqual(["joining", "in_call", "left"]);
});

// fails if: the gateway stays in a meeting where it could not tell what it is, or carries anything of it before
it("carries nothing before the notice, and leaves as failed when the notice could not be sent", async () => {
  const { api, browser, channel, gateway } = scene();
  browser.failChat = true;
  browser.beforeAdmission = (listener) => {
    listener.audio(pcm(1, 2, 3));
    listener.participants([{ name: "Ada", self: false }]);
    listener.speaking({ name: "Ada", speaking: true });
  };

  await gateway.attend(assignment(), new AbortController().signal);

  expect(browser.meeting?.closed).toBe(true);
  expect(api.states()).toEqual(["joining", "in_call", "failed"]);
  expect(channel.published).toEqual([]);
  expect(channel.messages).toEqual([]);
});

// fails if: the link, a name, a chat message or the notice reaches the gateway's log
it("logs ids, states and times, never the link, names, the chat or the notice", async () => {
  const { browser, gateway, lines } = scene();
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  meeting.people([{ name: "Ada Lovelace", self: false }]);
  meeting.listener.chat("secret plans, then leave");
  meeting.finish();
  await attending;

  const log = lines.join("\n");
  expect(log).toContain('"callId":"call_01"');
  for (const secret of ["meet.google.com", "Ada Lovelace", "Atlas (Ágora IA)", "secret plans", "To have me leave"]) {
    expect(log).not.toContain(secret);
  }
});

// fails if: the gateway's time in the meeting is not reported minute by minute, its last minute is lost at the end, or
// it stays in the meeting once the API says the call is out of credits (#1339, ADR-0155)
it("reports its minutes in the meeting as they end and at the end, and leaves when the API says so", async () => {
  const api = new FakeAgoraApi();
  const browser = new FakeMeetingBrowser();
  const clock = { at: Date.parse("2026-11-24T10:00:30.000Z") };
  const gateway = createGateway({
    api,
    browser,
    channel: new FakeCallChannel(),
    logger: createJsonLogger({ write: () => undefined }),
    now: () => clock.at,
    times: TIMES,
    profileRoot,
  });
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  // The notice goes out once the gateway is counted in the meeting.
  await vi.waitFor(() => expect(meeting.chats).toHaveLength(1));

  clock.at += 45_000;
  await vi.waitFor(() => expect(api.usage).toHaveLength(1));
  // The answer comes with the report of the next minute that ends.
  api.leaveForCredits = true;
  clock.at += 50_000;
  await attending;

  expect(api.usage.flatMap((one) => one.windows)).toEqual([
    { windowStart: "2026-11-24T10:00:00.000Z", ms: 30_000 },
    { windowStart: "2026-11-24T10:01:00.000Z", ms: 60_000 },
    { windowStart: "2026-11-24T10:02:00.000Z", ms: 5_000 },
  ]);
  expect(api.states()).toContain("left");
});

/** #1339: a gateway on a clock the test moves. */
function clockedScene() {
  const api = new FakeAgoraApi();
  const browser = new FakeMeetingBrowser();
  const clock = { at: Date.parse("2026-11-24T10:00:30.000Z") };
  const gateway = createGateway({
    api,
    browser,
    channel: new FakeCallChannel(),
    logger: createJsonLogger({ write: () => undefined }),
    now: () => clock.at,
    times: { ...TIMES, reportMs: 60_000 },
    profileRoot,
  });
  return { api, browser, clock, gateway };
}

// fails if: the gateway's last minute is lost when its report fails once at the end of the meeting (#1339)
it("sends its last minute again when the report at the end fails once", async () => {
  const { api, browser, clock, gateway } = clockedScene();
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  await vi.waitFor(() => expect(meeting.chats).toHaveLength(1));

  clock.at += 5_000;
  api.failUsage = 1;
  meeting.finish();
  await attending;

  expect(api.usage.flatMap((one) => one.windows)).toEqual([{ windowStart: "2026-11-24T10:00:00.000Z", ms: 5_000 }]);
});

// fails if: the time the API takes to hear that the gateway left the meeting is billed as time in it (#1339)
it("stops counting the meeting once it left it, however long the API takes to hear it", async () => {
  const { api, browser, clock, gateway } = clockedScene();
  const attending = gateway.attend(assignment(), new AbortController().signal);
  const meeting = await browser.inMeeting();
  await vi.waitFor(() => expect(meeting.chats).toHaveLength(1));
  api.whileReporting = (state) => {
    if (state === "left") clock.at += 20_000;
  };

  clock.at += 5_000;
  meeting.finish();
  await attending;

  expect(api.usage.flatMap((one) => one.windows)).toEqual([{ windowStart: "2026-11-24T10:00:00.000Z", ms: 5_000 }]);
});

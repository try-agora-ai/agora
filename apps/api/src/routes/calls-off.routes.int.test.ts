import { Problem, toPublicId } from "@agora/contracts";
import { makeTestDeps, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";

// #1070: calls are off for the launch. A server without the meeting bot's variables has no call to offer: every route
// of calls answers as if it did not exist.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: a route of calls answers anything but 404 on a server without the meeting bot
it("answers 404 to every route of calls, the bot's webhook and the calendar invites without the meeting bot", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { roomId, agentId } = await roomWithAgent(deps, ada);
  const headers = await signIn(deps, "google", ada);
  const room = toPublicId("room", roomId);
  const call = toPublicId("call", "0190a0b0-0000-7000-8000-000000000000");
  const json = new Headers(headers);
  json.set("content-type", "application/json");

  const requests: Array<[string, RequestInit]> = [
    [`/rooms/${room}/calls`, { headers }],
    [`/rooms/${room}/calls/active`, { headers }],
    [`/rooms/${room}/calls/${call}`, { headers }],
    [
      `/rooms/${room}/calls`,
      {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          eventId: crypto.randomUUID(),
          meetingUrl: "https://meet.google.com/abc-defg-hij",
          agentIds: [toPublicId("agent", agentId)],
        }),
      },
    ],
    [`/rooms/${room}/calls/${call}`, { method: "DELETE", headers }],
    ["/internal/meeting-bot/webhooks", { method: "POST", body: "{}" }],
    ["/internal/calendar/invites", { method: "POST", body: "{}" }],
  ];

  const answers = [];
  for (const [path, init] of requests) {
    const res = await app.request(path, init);
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    answers.push([init.method ?? "GET", path, res.status, problem.success ? problem.data.code : null]);
  }
  expect(answers).toEqual([
    ["GET", `/rooms/${room}/calls`, 404, "not_found"],
    ["GET", `/rooms/${room}/calls/active`, 404, "not_found"],
    ["GET", `/rooms/${room}/calls/${call}`, 404, "not_found"],
    ["POST", `/rooms/${room}/calls`, 404, "not_found"],
    ["DELETE", `/rooms/${room}/calls/${call}`, 404, "not_found"],
    ["POST", "/internal/meeting-bot/webhooks", 404, "not_found"],
    ["POST", "/internal/calendar/invites", 404, "not_found"],
  ]);
});

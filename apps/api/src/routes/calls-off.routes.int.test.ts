import { Problem, toPublicId } from "@agora/contracts";
import {
  fakeCallMedia,
  fakeCallServices,
  fakeMeetingGateway,
  makeTestDeps,
  roomWithAgent,
  signIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";

// #1070: calls are off for the launch. #1214 (ADR-0138): a server without the LiveKit variables has no call to offer:
// every route of calls answers as if it did not exist. #1230 (ADR-0143): nor does one without the meeting gateway
// offer a call in an external meeting.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: a route of calls answers anything but 404 on a server without the call media
it.each([
  ["nothing of calls", () => makeTestDeps()],
  ["only the meeting gateway", () => makeTestDeps({ meetingGateway: fakeMeetingGateway() })],
  [
    "the calls' services and the calendar invites",
    () =>
      makeTestDeps({
        calls: { ...fakeCallServices(), calendarInvites: { domain: "agents.test", secret: "an-invite-secret" } },
      }),
  ],
])("answers 404 to every route of calls without the call media: %s", async (_name, depsOf) => {
  const deps = depsOf();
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
    [`/rooms/${room}/call/join`, { method: "POST", headers }],
    ["/internal/call-media/webhooks", { method: "POST", body: "{}" }],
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
    ["POST", `/rooms/${room}/call/join`, 404, "not_found"],
    ["POST", "/internal/call-media/webhooks", 404, "not_found"],
    ["POST", "/internal/meeting-bot/webhooks", 404, "not_found"],
    ["POST", "/internal/calendar/invites", 404, "not_found"],
  ]);
});

// fails if: a server with calls inside the Room but no meeting gateway offers a call in an external meeting
it("answers 404 to a call in an external meeting without the meeting gateway, and starts nothing", async () => {
  const media = fakeCallMedia();
  const deps = makeTestDeps({ callMedia: media });
  const app = createApp(deps);
  const { roomId, agentId } = await roomWithAgent(deps, ada);
  const headers = new Headers(await signIn(deps, "google", ada));
  headers.set("content-type", "application/json");
  const room = toPublicId("room", roomId);

  const res = await app.request(`/rooms/${room}/calls`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      eventId: crypto.randomUUID(),
      meetingUrl: "https://zoom.us/j/81234567890",
      agentIds: [toPublicId("agent", agentId)],
    }),
  });

  expect([res.status, Problem.parse(await res.json()).code]).toEqual([404, "not_found"]);
  expect(media.opened).toEqual([]);
  const active = await app.request(`/rooms/${room}/calls/active`, { headers });
  expect(await active.json()).toEqual({ call: null });
});

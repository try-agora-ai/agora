// #381: what the Room keeps of a stop and of a request taken out of the queue, and the answer that comes after the
// conversation moved on, with the click that goes back to the request (epic #4, P10 and P11).
import { ROOM } from "./room.mjs";

const BEFORE = [
  ["day"],
  ["message", "bruno", "The launch brief is in the doc. Can someone check the risks before Thursday?"],
];
// Step 6 of the demonstration: the run ended, so the request has no label; nothing of the answer is posted, not even
// what Atlas wrote before the stop.
const stopped = (done) => [
  ...BEFORE,
  ["message", "ana", [[["agent", "atlas"], "open an issue for the drop-off"]]],
  ["line", "stopped", { "system-line-stopped-done": { content: done } }],
];
const ANSWER =
  "Three risks remain before the review:\n1. Onboarding drop-off at step 3 is above target.\n2. Pricing copy is not approved yet.\n3. Support has no runbook for the new plan.";
// The request, the 4 messages that came after it and the answer at the end of the log (ADR-0010).
const MOVED_ON = [
  ["day"],
  ["message", "ana", [[["agent", "atlas"], "summarize the launch risks"]]],
  ["message", "bruno", "Pricing copy is still waiting for legal."],
  ["message", "carla", "I'll add the support runbook to the brief."],
  ["message", "bruno", "Legal said Friday at the latest."],
  ["message", "diego", "Then the review moves to Monday."],
  ["answer", "atlas", ANSWER, ["Ana Souza", "summarize the launch risks", "· 4 newer messages"]],
];

export const lines = {
  prelude: ROOM,
  screens: [
    [
      // The approval request of #380 that Bruno approved sits between the request and the line, where it entered the
      // log; README, "Limites conhecidos".
      "Room / Several agents / Stopped · After an action",
      `room(screen,${JSON.stringify({ me: "carla", viewer: "member", log: stopped("Created an issue in Linear") })})`,
    ],
    [
      "Room / Several agents / Stopped · Nothing done",
      `room(screen,${JSON.stringify({ me: "carla", viewer: "member", log: stopped("Nothing had been done in other tools.") })})`,
    ],
    [
      "Room / Several agents / Removed from queue",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: [
          ...BEFORE,
          ["message", "ana", [[["agent", "atlas", "working"], "summarize the launch risks"]]],
          ["message", "bruno", [[["agent", "atlas"], "draft the review agenda"]]],
          ["line", "removed-from-queue"],
        ],
        working: ["one", "Atlas", "is writing…"],
      })})`,
    ],
    [
      "Room / Several agents / Answer · 4 newer messages",
      `room(screen,${JSON.stringify({ me: "carla", viewer: "member", log: MOVED_ON })})`,
    ],
    [
      // A click on the reply quote scrolls to the request and marks it for a moment; the answer is below, out of view.
      "Room / Several agents / Answer · Went to the request",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: [...BEFORE, ...MOVED_ON.slice(1, 4)],
        highlight: 2,
      })})`,
    ],
  ],
};

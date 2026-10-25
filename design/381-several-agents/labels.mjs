// #381: the state of each run beside its @agent in the request, with two and three agents in one message, the same
// agent asked twice, the Owner who only reads, and Stop asking first (epic #4, P1, P10, P11 and P13).
import { ROOM } from "./room.mjs";

const BEFORE = [
  ["day"],
  ["message", "bruno", "The launch brief is in the doc. Can someone check the risks before Thursday?"],
];
// Step 4 of the demonstration: Redator waits for Analista's numbers.
const TWO = [
  [["agent", "analista", "working"], "pull last week's signup numbers"],
  ["and", ["agent", "redator", "waiting", "analista"], "write the summary"],
];
// The Owner who only reads sees the same request; room.mjs gives the labels without the gestures to the reader.
const TWO_AGENTS = [...BEFORE, ["message", "ana", TWO]];

const SEVERAL = ["several", "Analista and Redator", "are working · Redator is waiting for @Analista"];

const stopQuestion = (variant, note) => {
  const P = `dialog-alert-small-${variant}`;
  const d = {
    [`${P}-title`]: { content: "Stop Atlas?" },
    [`${P}-description`]: {
      content: "Atlas stops now and nothing of its answer is posted. What it already did in other tools stays done.",
    },
    [`${P}-cancel/button-outline-label`]: { content: "Cancel" },
    [`${P}-primary/button-destructive${variant === "submitting" ? "-loading" : ""}-label`]: { content: "Stop" },
  };
  if (note) d[`${P}-note`] = { content: note };
  return d;
};
// Ana stops the run she asked for; any active member could (P10).
const STOPPING = [...BEFORE, ["message", "ana", [[["agent", "atlas", "working"], "open an issue for the drop-off"]]]];

export const labels = {
  prelude: ROOM,
  screens: [
    [
      "Room / Several agents / Two agents · One waiting",
      `room(screen,${JSON.stringify({ me: "carla", viewer: "member", log: TWO_AGENTS, working: SEVERAL })})`,
    ],
    [
      // Three runs work at once, the most a Room runs (P1): Atlas, asked by Bruno before, Analista and Redator, who
      // waits; Ana's request to Atlas waits for Atlas to finish Bruno's.
      "Room / Several agents / Three agents · One queued",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: [
          ["day"],
          ["message", "bruno", [[["agent", "atlas", "working"], "check the pricing page"]]],
          [
            "message",
            "ana",
            [
              [["agent", "analista", "working"], "pull last week's signup numbers"],
              ["and", ["agent", "redator", "waiting", "analista"], "write the summary"],
              ["then", ["agent", "atlas", "queued"], "open an issue"],
            ],
          ],
        ],
        working: ["several", "Atlas, Analista and 1 more", "are working · Redator is waiting for @Analista"],
      })})`,
    ],
    [
      // Scrolled up to the request: the approval request of #380 comes after it in the log, below what is shown, and
      // the line is pinned above the composer. A run that awaits approval isn't working, so the line leaves it out.
      "Room / Several agents / Awaiting approval · Scrolled up",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: [
          ...BEFORE,
          [
            "message",
            "ana",
            [
              [["agent", "atlas", "awaiting-approval"], "open an issue for the drop-off"],
              ["and", ["agent", "redator", "working"], "write the summary"],
            ],
          ],
        ],
        working: ["one", "Redator", "is writing…"],
        pinned: true,
      })})`,
    ],
    [
      // Step 5 of the demonstration: Bruno asks Atlas while it answers Ana; his request waits in the queue.
      "Room / Several agents / Same agent · Queued",
      `room(screen,${JSON.stringify({
        me: "bruno",
        viewer: "member",
        log: [
          ...BEFORE,
          ["message", "ana", [[["agent", "atlas", "working"], "summarize the launch risks"]]],
          ["message", "bruno", [[["agent", "atlas", "queued"], "draft the review agenda"]]],
        ],
        working: ["with-queue", "Atlas", "is working · 1 waiting"],
      })})`,
    ],
    [
      "Room / Several agents / Owner reading",
      `room(screen,${JSON.stringify({ me: "diego", viewer: "reader", log: TWO_AGENTS, working: SEVERAL })})`,
    ],
    [
      // Stopping someone's run can't be undone, so Stop asks first (docs/DESIGN.md, "Ação destrutiva"); Remove from
      // queue doesn't, as the request can be sent again.
      "Room / Several agents / Stop · Confirm",
      `room(screen,${JSON.stringify({ me: "ana", viewer: "member", log: STOPPING, working: ["one", "Atlas", "is writing…"] })});scrim(screen);dialog(screen,"dialog-alert-small-default",${JSON.stringify(stopQuestion("default"))})`,
    ],
    [
      // An action already running in another tool finishes before the stop, so the record is exact (P10).
      "Room / Several agents / Stop · Stopping",
      `room(screen,${JSON.stringify({ me: "ana", viewer: "member", log: STOPPING, working: ["one", "Atlas", "is writing…"] })});scrim(screen);dialog(screen,"dialog-alert-small-submitting",${JSON.stringify(stopQuestion("submitting", "An action already running in another tool finishes first."))})`,
    ],
  ],
};

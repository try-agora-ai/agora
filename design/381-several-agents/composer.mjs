// #381: a message the Room refuses whole, with the draft kept and the reason above the composer (epic #4, P1), as the
// mention of an agent no longer in the Room (design/17-agents).
import { ROOM } from "./room.mjs";

const LOG = [
  ["day"],
  ["message", "bruno", "The launch brief is in the doc. Can someone check the risks before Thursday?"],
  ["message", "ana", [[["agent", "atlas", "working"], "summarize the launch risks"]]],
];

export const composer = {
  prelude: ROOM,
  screens: [
    [
      "Room / Several agents / Composer · Too many agents",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: LOG,
        working: ["one", "Atlas", "is writing…"],
        draft: [
          ["agent", "analista"],
          ["agent", "redator"],
          ["agent", "atlas"],
          ["agent", "scribe"],
          "compare the launch numbers",
        ],
        refusal: "Mention up to 3 agents in one message.",
      })})`,
    ],
    [
      // Atlas works on Ana's request and 5 more wait for it in this Room, the most a queue takes (P1).
      "Room / Several agents / Composer · Queue full",
      `room(screen,${JSON.stringify({
        me: "carla",
        viewer: "member",
        log: LOG,
        working: ["with-queue", "Atlas", "is working · 5 waiting"],
        draft: [["agent", "atlas"], "draft the release notes"],
        refusal: "Atlas already has 5 requests waiting here. Try again when one finishes.",
      })})`,
    ],
  ],
};

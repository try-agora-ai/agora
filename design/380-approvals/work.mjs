import { ROOM } from "./room.mjs";

// The Work list while Rooms have a pending approval (epic #4, P12): every active member of the Room sees "Approval
// needed" on it, open or not, and only that: never the agent, the Tool, the operation or an argument. The mark comes
// live through the person's channel (room.attention, without content) and goes with the decision. Bruno Lima is in
// general; launch-plan waits for an approval, pricing too and has a mention for him, research only a mention.
const screens = [
  [
    "Work / Approval needed / Room list",
    `room(screen,${JSON.stringify({
      me: "bruno",
      rooms: [
        ["general", "a"],
        ["launch-plan", "p"],
        ["pricing", "mp"],
        ["research", "m"],
      ],
      room: "general",
      log: [
        ["ana", "Welcome to the new folks this week!"],
        ["diego", "Reminder: the launch review moved to Thursday at 10."],
        ["bruno", "Thanks, I'll be there."],
      ],
    })})`,
  ],
];

export const work = { prelude: ROOM, screens };

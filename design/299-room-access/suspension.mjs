import { ROOM } from "./room.mjs";

// The suspension (#3, P5): Bruno Lima lost access to Sales playbook, a Collection of launch-plan. Everyone left in the
// Room sees the line and the member marked in Members; Bruno sees the Room in Work marked "No access" and, opening it,
// only its name and why. A person who joins the workspace without access to the Collections of general joins it
// suspended (P7).
const ROOMS = [
  ["general", false],
  ["launch-plan", false],
  ["research", false],
];
const SUSPENDED_ROOMS = [
  ["general", false],
  ["launch-plan", true],
  ["research", false],
];
const LOST = "Bruno Lima lost access to Sales playbook and is suspended";
const LOG = [
  ["message", "bruno", "I'll send the pricing summary to Atlas before the review."],
  ["line", "suspended", LOST],
  ["message", "ana", "Bruno's access changed, I'll ask an Owner about Sales playbook."],
  ["message", "carla", "Thanks. Diego, can you take the pricing part until then?"],
];
const MEMBERS = (admin) => [
  ["carla", "Admin", { menu: admin }],
  ["ana", "Member", { menu: admin }],
  ["bruno", "Member", { menu: admin, suspended: 1 }],
  ["diego", "Member", { menu: !admin }],
];
const asRoom = (cfg) => JSON.stringify({ rooms: ROOMS, room: "launch-plan", log: LOG, ...cfg });

const NO_LONGER = {
  title: "No access",
  body: "You no longer have access to a Collection this Room uses. An Owner can give it back.",
};

const screens = [
  [
    "Room / Members / Suspended · Admin view",
    `room(screen,${asRoom({ me: "carla", admin: true, panel: { members: MEMBERS(true) } })})`,
  ],
  [
    "Room / Members / Suspended · Member view",
    `room(screen,${asRoom({ me: "diego", admin: false, panel: { members: MEMBERS(false) } })})`,
  ],
  [
    "Room / Conversation / Suspended and back",
    `room(screen,${asRoom({
      me: "carla",
      admin: true,
      log: [
        ["line", "suspended", LOST],
        ["message", "ana", "Bruno's access changed, I'll ask an Owner about Sales playbook."],
        ["message", "carla", "Done, Bruno has it again."],
        ["line", "reinstated", "Bruno Lima is back"],
        ["message", "bruno", "Thanks! Sending the pricing summary now."],
      ],
    })})`,
  ],
  // Bruno's view: the other Rooms as before, launch-plan marked in the list.
  [
    "Work / No access / Room list",
    `room(screen,${JSON.stringify({
      me: "bruno",
      rooms: SUSPENDED_ROOMS,
      room: "general",
      admin: false,
      log: [
        ["message", "ana", "Welcome to the new folks this week!"],
        ["message", "bruno", "Hi all, glad to be here."],
      ],
    })})`,
  ],
  [
    "Work / No access / Room open",
    `room(screen,${JSON.stringify({ me: "bruno", rooms: SUSPENDED_ROOMS, room: "launch-plan", noAccess: NO_LONGER })})`,
  ],
  // The stream of the open Room ends with member.suspended (E5): the conversation goes at once, and the notice says
  // it happened while the Room was open. The alternative, without the notice, is "Room open".
  [
    "Work / No access / Stream ended",
    `room(screen,${JSON.stringify({
      me: "bruno",
      rooms: SUSPENDED_ROOMS,
      room: "launch-plan",
      noAccess: { ...NO_LONGER, notice: "Your access to launch-plan changed while you had it open." },
    })})`,
  ],
  [
    "Work / No access / General after joining",
    `room(screen,${JSON.stringify({
      me: "elisa",
      rooms: [["general", true]],
      room: "general",
      noAccess: {
        title: "No access",
        body: "This Room uses a Collection you don't have access to yet. An Owner can give it to you.",
      },
    })})`,
  ],
];

export const suspension = { prelude: ROOM, screens };

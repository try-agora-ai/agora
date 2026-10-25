import { ROOM } from "./room.mjs";

// The approval request in launch-plan (epic #4, steps 2 and 3 of the demonstration): Ana Souza asked Atlas for an
// issue in Linear; create_issue needs approval, so the run waits and the card enters the conversation. Bruno Lima
// decides; the card then says who decided and what happened to the action, and Atlas answers after it.
const ARGUMENTS = [
  ["default", "team", "Product"],
  ["default", "title", "Onboarding drop-off at step 3 is above target"],
  ["default", "priority", "2"],
  ["default", "labels", '["launch", "onboarding"]'],
  [
    "default",
    "description",
    "Drop-off at step 3 of onboarding is 38%, above the 25% target set for the launch. Found in launch-plan on Oct 25.",
  ],
];
// A description long enough to be folded: the card keeps it whole and shows five lines with "Show all".
const LONG_DESCRIPTION =
  "Drop-off at step 3 of onboarding is 38%, above the 25% target set for the launch. Found in launch-plan on Oct 25.\n\n" +
  "What we know:\n- The drop happens on the screen that asks for the team size, after the email is confirmed.\n" +
  "- It started with the release of Oct 18, when the field became required.\n" +
  "- Mobile is worse than desktop: 46% against 31%.\n- Support got 14 tickets about it this week.\n\n" +
  "What to do first:\n1. Make the team size optional again behind the onboarding flag.\n" +
  "2. Add an event for leaving step 3, so we can see where people stop.\n" +
  "3. Check with Sales whether they still need the field before the first call.\n\n" +
  "Owner until the review: Ana Souza. Review on Thursday, with Bruno Lima and Carla Dias.";
const longArguments = (state) => [...ARGUMENTS.slice(0, -1), [state, "description", LONG_DESCRIPTION]];

const ASK = [
  "ana",
  "@Atlas open an issue in Linear for the onboarding drop-off at step 3, high priority, for Product.",
];
const LONG_ASK = [
  "ana",
  "@Atlas open an issue in Linear for the onboarding drop-off at step 3, with everything we found today in it.",
];
// The Rooms of Bruno's list: launch-plan open, with "Approval needed" while the request is pending (P12).
const ROOMS = (pending) => [
  ["general", ""],
  ["launch-plan", pending ? "ap" : "a"],
  ["research", "m"],
];
const at = (variant, after = [], cfg = {}) =>
  `room(screen,${JSON.stringify({
    me: "bruno",
    rooms: ROOMS(variant === "pending-member"),
    room: "launch-plan",
    log: [ASK, ["card", variant, ARGUMENTS], ...after],
    ...cfg,
  })})`;

const screens = [
  ["Room / Approval / Pending", at("pending-member")],
  // The Owner reads launch-plan from Manage → All rooms: not a member, so it isn't in the list, nothing marks it,
  // and the card has no Approve nor Decline (P3).
  [
    "Room / Approval / Pending · Owner reading",
    at("pending-reader", [], {
      me: "carla",
      owner: true,
      rooms: [
        ["general", ""],
        ["research", ""],
      ],
    }),
  ],
  [
    "Room / Approval / Long argument",
    `room(screen,${JSON.stringify({ me: "bruno", rooms: ROOMS(true), room: "launch-plan", log: [LONG_ASK, ["card", "pending-member", longArguments("cut")]] })})`,
  ],
  // Taller than the others, so the whole card shows instead of scrolling out of the top of the conversation.
  [
    "Room / Approval / Long argument · Shown all",
    `room(screen,${JSON.stringify({ me: "bruno", rooms: ROOMS(true), room: "launch-plan", log: [LONG_ASK, ["card", "pending-member", longArguments("expanded")]] })})`,
    1240,
  ],
  ["Room / Approval / Approved", at("approved-member")],
  ["Room / Approval / Running", at("running-member")],
  [
    "Room / Approval / Done",
    at("done-member", [
      [
        "answer",
        "Created PRO-142 in Linear: Onboarding drop-off at step 3 is above target. It's high priority, with the launch and onboarding labels.",
      ],
    ]),
  ],
  [
    "Room / Approval / Failed",
    at("failed-member", [["answer", "Linear returned an error, so the issue wasn't created. Ask me again to retry."]]),
  ],
  [
    "Room / Approval / Interrupted",
    at("interrupted-member", [
      [
        "answer",
        "I lost track of the request to Linear, so the issue may or may not exist. Check Product in Linear before asking me again.",
      ],
    ]),
  ],
  [
    "Room / Approval / Not allowed",
    at("not-allowed-member", [["answer", "Linear is no longer allowed in this Room, so I couldn't create the issue."]]),
  ],
  [
    "Room / Approval / Declined",
    at("declined-member", [
      [
        "answer",
        "Bruno Lima declined, so I didn't create the issue. The title I had was: Onboarding drop-off at step 3 is above target.",
      ],
    ]),
  ],
  [
    "Room / Approval / Expired",
    at("expired-member", [["answer", "No one decided on the request in 24 h, so I didn't create the issue."]]),
  ],
  // The run was stopped while it waited (P10): nothing of the answer is posted, and the request isn't needed anymore.
  ["Room / Approval / Not needed", at("not-needed-member")],
  // Bruno pressed Approve after the request had expired: the decision is refused (approval_expired, P9).
  [
    "Room / Approval / Approved too late",
    at("too-late-member", [["answer", "No one decided on the request in 24 h, so I didn't create the issue."]]),
  ],
];

export const conversation = { prelude: ROOM, screens };

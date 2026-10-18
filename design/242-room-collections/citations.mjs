import { ROOM } from "./room.mjs";

// The citations of an agent's answer (#2, citation, as Dust does with Notion): a number inline with the icon of the
// source, the passage on hover or keyboard focus, the origin on click, and the sources cited at the end.
const ASK = ["message", "carla", "@Atlas what could still delay the launch review?"];
const BRUNO = ["message", "bruno", "The launch review is on Thursday. Anything still open?"];
const mark = (source, number, state = "default") => [source, state, number];

const THREE = [
  ["Three risks remain before the review:"],
  ["1. Onboarding drop-off at step 3 is above target.", mark("notion", 1)],
  ["2. The copy of the pricing page is not approved yet.", mark("google-drive", 2)],
  ["3. Support has no runbook for the new plan.", mark("file", 3)],
];
const THREE_SOURCES = [
  ["notion", "default", 1, "Roadmap"],
  ["google-drive", "default", 2, "Pricing review"],
  ["file", "default", 3, "Support plan.pdf"],
];
// The passages are the ones Conversation / Citation card keeps, as the citation stores them (#250).
const PASSAGE = {
  notion: "Onboarding drop-off at step 3 is 38%, above the 25% target we set for the launch.",
  file: "There is no runbook for the new plan yet. Support needs two days to rehearse it before launch.",
  deleted: "Annual plans keep the 2025 price until renewal; monthly plans move in January.",
};
const withState = (lines, at, state) =>
  lines.map((line, i) => (i === at ? [line[0], [line[1][0], state, line[1][2]]] : line));

const answer = (cfg, ask = ASK) =>
  `a=room(screen,${JSON.stringify({ me: "carla", admin: true, log: [BRUNO, ask, ["answer", cfg]] })})`;
const withCard = (cfg, ask) => `${answer(cfg, ask)};card(screen,a,${JSON.stringify(cfg)})`;

const screens = [
  [
    "Room / Citations / One source",
    answer({
      lines: [
        ["Onboarding is the main risk: drop-off at step 3 is 38%,"],
        ["above the 25% target.", mark("notion", 1)],
      ],
      sources: [["notion", "default", 1, "Roadmap"]],
    }),
  ],
  ["Room / Citations / Three sources", answer({ lines: THREE, sources: THREE_SOURCES })],
  [
    "Room / Citations / Two marks in one passage",
    answer({
      lines: [
        ["Onboarding is the main risk, and pricing adds to it: drop-off"],
        ["is above target and the price page waits on legal.", mark("notion", 1), mark("google-drive", 2)],
      ],
      sources: THREE_SOURCES.slice(0, 2),
    }),
  ],
  [
    "Room / Citations / Hover",
    withCard({
      lines: withState(THREE, 1, "hover"),
      sources: THREE_SOURCES,
      at: [1, 0],
      card: ["notion", "default", "Roadmap", PASSAGE.notion],
    }),
  ],
  [
    "Room / Citations / Keyboard focus",
    withCard({
      lines: withState(THREE, 3, "focus"),
      sources: THREE_SOURCES,
      at: [3, 0],
      card: ["file", "default", "Support plan.pdf", PASSAGE.file],
    }),
  ],
  [
    "Room / Citations / Deleted at the source",
    withCard(
      {
        lines: [
          ["Annual plans keep the 2025 price until renewal,", mark("notion", 1, "missing")],
          ["and the copy of the new page waits on legal.", mark("google-drive", 2)],
        ],
        sources: [
          ["notion", "missing", 1, "Pricing 2025"],
          ["google-drive", "default", 2, "Pricing review"],
        ],
        // Over the line, so the Sources below show the deleted one marked.
        at: [0, 0],
        above: true,
        card: ["notion", "missing", "Pricing 2025", PASSAGE.deleted],
      },
      ["message", "carla", "@Atlas do annual plans change price in January?"],
    ),
  ],
];

export const citations = { prelude: ROOM, screens };

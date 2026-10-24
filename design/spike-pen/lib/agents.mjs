import { cell, component, icon, LINE_12, LINE_13, text } from "./nodes.mjs";

// #17: agents in a Room and mentions. Proposals, named by what they are; the screens are in design/17-agents/.
// The mark beside an agent's name wherever it shows (#16), and the one of an agent archived in Library.
const agentBadgeLook = {
  Agent: { fill: "$color/secondary", label: "Agent" },
  Archived: { stroke: "$color/border", label: "Archived" },
};

export const agentBadges = Object.entries(agentBadgeLook).map(([kind, look]) => {
  const id = `agent-badge-${kind.toLowerCase()}`;
  return component(
    id,
    "Agents",
    "Agent badge",
    { Kind: kind },
    {
      height: 18,
      layout: "horizontal",
      padding: [0, "$spacing/1.5"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(look.fill && { fill: look.fill }),
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [text(`${id}-label`, "Label", look.label, 11, "500", "$color/foreground")],
    },
  );
});

// Someone who can be mentioned, in the list over the composer and in Add agent: avatar, name, the Agent badge for an
// agent, and a secondary line (off in the mention list). Add agent turns the check on for an agent chosen.
export const mentionOptions = ["Agent", "Person"].flatMap((kind) =>
  ["Default", "Active"].map((state) => {
    const id = `mention-option-${kind}-${state}`.toLowerCase();
    return component(
      id,
      "Agents",
      "Mention option",
      { Kind: kind, State: state },
      {
        width: 336,
        height: 52,
        layout: "horizontal",
        gap: "$spacing/3",
        padding: ["$spacing/2", "$spacing/3"],
        alignItems: "center",
        cornerRadius: "$radius/md",
        ...(state === "Active" && { fill: "$color/muted" }),
        children: [
          {
            type: "ref",
            id: `${id}-avatar`,
            name: "Avatar",
            ref: `avatar-${kind.toLowerCase()}`,
            descendants: { [`avatar-${kind.toLowerCase()}-initials`]: { content: kind === "Agent" ? "AT" : "AS" } },
          },
          {
            type: "frame",
            id: `${id}-texts`,
            name: "Texts",
            width: "fill_container",
            layout: "vertical",
            children: [
              {
                type: "frame",
                id: `${id}-title`,
                name: "Title",
                layout: "horizontal",
                gap: "$spacing/1.5",
                alignItems: "center",
                children: [
                  text(`${id}-name`, "Name", kind === "Agent" ? "Atlas" : "Ana Souza", 14, "500", "$color/foreground"),
                  ...(kind === "Agent"
                    ? [{ type: "ref", id: `${id}-badge`, name: "Agent badge", ref: "agent-badge-agent" }]
                    : []),
                ],
              },
              text(`${id}-detail`, "Detail", "What it does.", 12, "400", "$color/muted-foreground", {
                enabled: false,
              }),
            ],
          },
          icon(`${id}-check`, "check", 20, "$color/primary", { enabled: false }),
        ],
      },
    );
  }),
);

// #178: Library → Agents. An agent of the catalog: who (avatar, name with the Agent badge, description), its model and
// the actions of the person who may manage it. Kind=Workspace ends in the row menu (Edit, Archive), Active while the
// menu is open; Kind=Archived ends in Restore, its only action, so it shows instead of hiding in a menu. The screen
// turns the menu or Restore off (`-menu`, `-restore`, enabled:false) for a person who may not manage agents. The
// rest of the row opens the agent profile.
const agentBadgeRef = (id) => ({ type: "ref", id, name: "Agent badge", ref: "agent-badge-agent" });

export const agentCatalogRows = [
  ["Workspace", "Default"],
  ["Workspace", "Active"],
  ["Archived", "Default"],
].map(([kind, state]) => {
  const id = `agent-catalog-row-${kind}-${state}`.toLowerCase();
  return component(
    id,
    "Agents",
    "Agent catalog row",
    { Kind: kind, State: state },
    {
      width: 880,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: ["$spacing/3", "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(state === "Active" && { fill: "$color/muted" }),
      children: [
        cell(`${id}-who`, "Who", "fill_container", [
          {
            type: "ref",
            id: `${id}-avatar`,
            name: "Avatar",
            ref: "avatar-agent",
            descendants: { "avatar-agent-initials": { content: "AT" } },
          },
          {
            type: "frame",
            id: `${id}-texts`,
            name: "Texts",
            width: "fill_container",
            layout: "vertical",
            gap: "$spacing/0.5",
            children: [
              {
                type: "frame",
                id: `${id}-title`,
                name: "Title",
                layout: "horizontal",
                gap: "$spacing/2",
                alignItems: "center",
                children: [
                  text(`${id}-name`, "Name", "Atlas", 14, "500", "$color/foreground"),
                  agentBadgeRef(`${id}-badge`),
                ],
              },
              text(`${id}-description`, "Description", "Summarizes the Room", 13, "400", "$color/muted-foreground", {
                textGrowth: "fixed-width",
                width: "fill_container",
              }),
            ],
          },
        ]),
        cell(`${id}-model`, "Model", 160, [
          text(`${id}-model-text`, "Model", "GPT-5", 13, "400", "$color/muted-foreground"),
        ]),
        kind === "Workspace"
          ? {
              type: "ref",
              id: `${id}-menu`,
              name: "Row menu",
              ref: "button-ghost-icon",
              ...(state === "Active" && { fill: "$color/secondary" }),
            }
          : {
              type: "ref",
              id: `${id}-restore`,
              name: "Restore",
              ref: "button-outline",
              descendants: { "button-outline-label": { content: "Restore" } },
            },
      ],
    },
  );
});

// The agent profile, in a Sheet from the right (docs/DESIGN.md: "Detalhes do agent" is a Sheet, 400 wide): what the
// agent is, its model and version, who made it and who changed it last, and the actions at the foot. The screen turns
// the footer off (`-footer`, enabled:false) for a person who may not manage agents. Kind=Archived adds the Archived
// badge and offers Restore.
const profileFacts = [
  ["model", "Model", "GPT-5"],
  ["version", "Current version", "Version 3"],
  ["created", "Created by", "Ana Souza"],
  ["edited", "Last edited by", "Bruno Lima"],
];

export const agentProfiles = ["Workspace", "Archived"].map((kind) => {
  const id = `agent-profile-${kind.toLowerCase()}`;
  const archived = kind === "Archived";
  return component(
    id,
    "Agents",
    "Agent profile",
    { Kind: kind },
    {
      width: 400,
      height: 720,
      layout: "vertical",
      gap: "$spacing/6",
      padding: "$spacing/6",
      fill: "$color/background",
      stroke: "$color/border",
      strokeWidth: 1,
      children: [
        {
          type: "frame",
          id: `${id}-header`,
          name: "Header",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/3",
          children: [
            {
              type: "ref",
              id: `${id}-avatar`,
              name: "Avatar",
              ref: "avatar-agent",
              descendants: { "avatar-agent-initials": { content: "AT" } },
            },
            {
              type: "frame",
              id: `${id}-texts`,
              name: "Texts",
              width: "fill_container",
              layout: "vertical",
              gap: "$spacing/1.5",
              children: [
                {
                  type: "frame",
                  id: `${id}-title`,
                  name: "Title",
                  layout: "horizontal",
                  gap: "$spacing/2",
                  alignItems: "center",
                  children: [
                    text(`${id}-name`, "Name", "Atlas", 18, "600", "$color/foreground"),
                    agentBadgeRef(`${id}-badge`),
                    ...(archived
                      ? [{ type: "ref", id: `${id}-archived`, name: "Archived badge", ref: "agent-badge-archived" }]
                      : []),
                  ],
                },
                text(`${id}-description`, "Description", "Summarizes the Room", 14, "400", "$color/muted-foreground", {
                  textGrowth: "fixed-width",
                  width: "fill_container",
                  lineHeight: 1.5,
                }),
              ],
            },
            {
              type: "ref",
              id: `${id}-close`,
              name: "Close",
              ref: "button-ghost-icon",
              descendants: { "button-ghost-icon-glyph": { icon: "x" } },
            },
          ],
        },
        {
          type: "frame",
          id: `${id}-facts`,
          name: "Facts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/3",
          children: profileFacts.map(([key, label, value]) => ({
            type: "frame",
            id: `${id}-${key}`,
            name: label,
            width: "fill_container",
            layout: "horizontal",
            gap: "$spacing/6",
            children: [
              text(`${id}-${key}-label`, "Label", label, 14, "400", "$color/muted-foreground", {
                textGrowth: "fixed-width",
                width: 120,
              }),
              text(`${id}-${key}-value`, "Value", value, 14, "400", "$color/foreground"),
            ],
          })),
        },
        { type: "frame", id: `${id}-spacer`, name: "Spacer", width: "fill_container", height: "fill_container" },
        {
          type: "frame",
          id: `${id}-footer`,
          name: "Footer",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/4",
          children: [
            {
              type: "frame",
              id: `${id}-rule`,
              name: "Separator",
              width: "fill_container",
              height: 1,
              fill: "$color/border",
            },
            {
              type: "frame",
              id: `${id}-actions`,
              name: "Actions",
              width: "fill_container",
              layout: "horizontal",
              gap: "$spacing/2",
              justifyContent: "end",
              children: archived
                ? [
                    {
                      type: "ref",
                      id: `${id}-restore`,
                      name: "Restore",
                      ref: "button-default",
                      descendants: { "button-default-label": { content: "Restore" } },
                    },
                  ]
                : [
                    {
                      type: "ref",
                      id: `${id}-archive`,
                      name: "Archive",
                      ref: "button-outline",
                      descendants: { "button-outline-label": { content: "Archive" } },
                    },
                    {
                      type: "ref",
                      id: `${id}-edit`,
                      name: "Edit",
                      ref: "button-default",
                      descendants: { "button-default-label": { content: "Edit" } },
                    },
                  ],
            },
          ],
        },
      ],
    },
  );
});

// A Badge and, in its place, a dash, for a decision not taken yet (#300).
const decisionCell = (id, name, width, badge, label) =>
  cell(id, name, width, [
    {
      type: "ref",
      id: `${id}-badge`,
      name,
      ref: `badge-${badge}`,
      descendants: { [`badge-${badge}-label`]: { content: label } },
    },
    text(`${id}-none`, "None", "—", 13, "400", "$color/muted-foreground", { enabled: false }),
  ]);

// #22 (proposal, founder's acceptance pending): one run in Manage → Runs. The agent with its version and model, the
// Room, who asked, how long it took, its steps, its tokens (input / output), its estimated cost and how it ended: a
// Badge with the state and, when it stopped or failed, the reason in muted text. Ids, counts and states only, never
// anything of the conversation (design/22-runs/).
// #300 (proposal, founder's acceptance pending): the gate's decision (`-gate`: Released, Redone ×n, Held) and the
// checker's (`-checker`: Flagged, Not flagged, Error), each a Badge or a dash (`-none`). To fit them at 1440 the gap
// drops to 12, the columns narrow and the reason goes under the state.
export const runRow = component(
  "run-row-default",
  "Agents",
  "Run row",
  { State: "Default" },
  {
    width: 1040,
    height: 52,
    layout: "horizontal",
    gap: "$spacing/3",
    padding: ["$spacing/2", "$spacing/3"],
    alignItems: "center",
    cornerRadius: "$radius/md",
    children: [
      {
        type: "frame",
        id: "run-row-default-agent",
        name: "Agent",
        width: "fill_container",
        layout: "vertical",
        gap: "$spacing/0.5",
        children: [
          text("run-row-default-agent-name", "Name", "Atlas", 13, "500", "$color/foreground"),
          text("run-row-default-model", "Version and model", "v3 · gpt-4.1", 12, "400", "$color/muted-foreground"),
        ],
      },
      cell("run-row-default-room", "Room", 120, [
        icon("run-row-default-room-icon", "hash", 16, "$color/muted-foreground"),
        text("run-row-default-room-name", "Name", "launch-plan", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-requester", "Asked by", 112, [
        text("run-row-default-requester-name", "Name", "Ana Souza", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-duration", "Duration", 64, [
        text("run-row-default-duration-text", "Duration", "1m 12s", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-steps", "Steps", 40, [
        text("run-row-default-steps-text", "Steps", "3", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-tokens", "Tokens", 88, [
        text("run-row-default-tokens-text", "Tokens", "12.4k / 860", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-cost", "Cost", 64, [
        text("run-row-default-cost-text", "Cost", "$0.0318", 13, "500", "$color/foreground"),
      ]),
      {
        type: "frame",
        id: "run-row-default-state",
        name: "State",
        width: 128,
        layout: "vertical",
        gap: "$spacing/0.5",
        children: [
          {
            type: "ref",
            id: "run-row-default-badge",
            name: "State",
            ref: "badge-secondary",
            descendants: { "badge-secondary-label": { content: "Done" } },
          },
          text("run-row-default-reason", "Reason", "step limit", 12, "400", "$color/muted-foreground", {
            enabled: false,
          }),
        ],
      },
      decisionCell("run-row-default-gate", "Gate", 88, "secondary", "Released"),
      decisionCell("run-row-default-checker", "Checker", 88, "secondary", "Not flagged"),
    ],
  },
);

// #300 (proposal, founder's acceptance pending): one decision of the gate in the run's detail, in the order they
// were taken. The time (`-time`), what it means for the answer (`-title`) and why, in words (`-reason`): "permissions
// changed", "citation outside the Room". Never the answer's text.
const gateLook = {
  Redone: { glyph: "rotate-ccw", fill: "$color/secondary", mark: "$color/foreground", title: "Redone" },
  Released: { glyph: "check", fill: "$color/secondary", mark: "$color/foreground", title: "Released" },
  Held: { glyph: "x", fill: "$color/destructive", mark: "$color/primary-foreground", title: "Held" },
};

const gateSteps = Object.entries(gateLook).map(([decision, look]) => {
  const id = `gate-step-${decision.toLowerCase()}`;
  return component(
    id,
    "Agents",
    "Gate step",
    { Decision: decision },
    {
      width: 480,
      layout: "horizontal",
      gap: "$spacing/3",
      children: [
        {
          type: "frame",
          id: `${id}-mark`,
          name: "Mark",
          width: 24,
          height: 24,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/full",
          fill: look.fill,
          children: [icon(`${id}-glyph`, look.glyph, 14, look.mark)],
        },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            {
              type: "frame",
              id: `${id}-head`,
              name: "Head",
              width: "fill_container",
              layout: "horizontal",
              gap: "$spacing/2",
              alignItems: "center",
              children: [
                text(`${id}-title`, "Title", look.title, 13, "500", "$color/foreground", { lineHeight: LINE_13 }),
                text(`${id}-time`, "Time", "14:02:11", 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 }),
              ],
            },
            text(`${id}-reason`, "Reason", "permissions changed", 13, "400", "$color/muted-foreground", {
              lineHeight: LINE_13,
              textGrowth: "fixed-width",
              width: "fill_container",
            }),
          ],
        },
      ],
    },
  );
});

// #300 (proposal, founder's acceptance pending): what the checker said about the posted answer, in the run's detail:
// its Badge and score, or the error in words (`-detail`), with the time it answered (`-time`), or, for Result=None, why it said nothing
// (`-note`). It only observes (epic #3, P3): no Result holds or releases anything.
const checkerLook = {
  Flagged: { badge: "destructive", label: "Flagged", detail: "Score 0.91", weight: "500" },
  "Not flagged": { badge: "secondary", label: "Not flagged", detail: "Score 0.04", weight: "500" },
  Error: { badge: "outline", label: "Error", detail: "timeout", weight: "400" },
  None: { label: "—" },
};

const checkerResults = Object.entries(checkerLook).map(([result, look]) => {
  const id = `checker-result-${result.toLowerCase().replace(" ", "-")}`;
  const head = look.badge
    ? [
        {
          type: "ref",
          id: `${id}-badge`,
          name: "Result",
          ref: `badge-${look.badge}`,
          descendants: { [`badge-${look.badge}-label`]: { content: look.label } },
        },
        text(`${id}-detail`, "Detail", look.detail, 13, look.weight, "$color/foreground", { lineHeight: LINE_13 }),
        text(`${id}-time`, "Time", "14:02:28", 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 }),
      ]
    : [
        text(`${id}-none`, "None", look.label, 13, "400", "$color/muted-foreground", { lineHeight: LINE_13 }),
        text(
          `${id}-note`,
          "Note",
          "The run posted nothing, so there was nothing to check.",
          13,
          "400",
          "$color/muted-foreground",
          {
            lineHeight: LINE_13,
          },
        ),
      ];
  return component(
    id,
    "Agents",
    "Checker result",
    { Result: result },
    { width: 480, layout: "horizontal", gap: "$spacing/2", alignItems: "center", children: head },
  );
});

export const rows = [gateSteps, checkerResults];

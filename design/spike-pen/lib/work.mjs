import { component, icon, LINE_12, LINE_13, link, text } from "./nodes.mjs";

// #138: the Members panel of a Room, beside the conversation (docs/DESIGN.md: a panel, not an overlay).
export const panelHeader = component(
  "side-panel-header-members",
  "Work",
  "Side panel header",
  { Active: "Members" },
  {
    width: 312,
    height: 52,
    layout: "horizontal",
    gap: "$spacing/2",
    alignItems: "center",
    children: [
      {
        type: "frame",
        id: "side-panel-header-members-tab",
        name: "Tab",
        height: 36,
        layout: "horizontal",
        gap: "$spacing/2",
        padding: [0, "$spacing/2"],
        alignItems: "center",
        cornerRadius: "$radius/lg",
        fill: "$color/muted",
        children: [
          icon("side-panel-header-members-icon", "users", 18, "$color/foreground"),
          text("side-panel-header-members-label", "Label", "Members", 14, "400", "$color/foreground"),
        ],
      },
      { type: "frame", id: "side-panel-header-members-spacer", name: "Spacer", width: "fill_container", height: 1 },
      {
        type: "ref",
        id: "side-panel-header-members-close",
        name: "Close",
        ref: "button-ghost-icon",
        descendants: { "button-ghost-icon-glyph": { icon: "x", name: "Icon / Lucide / x" } },
      },
    ],
  },
);

// One request in the Room queue. Stop, Cancel, Try again and Dismiss are only for the person who asked and the Room
// admins; nothing here is posted to the conversation.
const itemLook = {
  Working: {
    card: true,
    status: "· reading Launch brief · 0:18",
    quote: ["Gabriel", "summarize the launch risks"],
    meta: "Asked at 9:14 · step 3 of up to 12",
    actions: ["View steps", "Stop"],
  },
  "Working expanded": {
    card: true,
    status: "· reading Launch brief · 0:18",
    quote: ["Gabriel", "summarize the launch risks"],
    meta: "Asked at 9:14 · step 3 of up to 12",
    steps: [
      ["done", "Read the conversation"],
      ["done", "Searched the Library · 4 results"],
      ["current", "Reading Launch brief"],
    ],
    actions: ["Hide steps", "Stop"],
  },
  Queued: {
    status: "· next in line",
    quote: ["Maya", "draft the support FAQ from the brief"],
    meta: "Asked at 9:16",
    actions: ["Cancel"],
  },
  Done: {
    status: "· answered at 9:12 · 0:38",
    quote: ["Alex", "compare onboarding feedback"],
    meta: "4 steps · read 2 sources",
    actions: ["Go to answer"],
  },
  Stopped: {
    card: true,
    glyph: "octagon-pause",
    status: "· stopped at the step limit",
    quote: ["Gabriel", "summarize the launch risks"],
    meta: "12 of 12 steps · nothing was posted",
    actions: ["Try again", "Dismiss"],
  },
  Failed: {
    card: true,
    glyph: "circle-alert",
    status: "· couldn't finish",
    statusColor: "$color/destructive",
    quote: ["Gabriel", "summarize the launch risks"],
    meta: "Google Drive didn't respond · nothing was posted",
    actions: ["Try again", "Dismiss"],
  },
};

const itemId = (state) => `activity-item-${state.toLowerCase().replace(" ", "-")}`;

export const queueItems = Object.entries(itemLook).map(([state, look]) => {
  const id = itemId(state);
  const working = state.startsWith("Working");
  return component(
    id,
    "Work",
    "Activity queue item",
    { State: state },
    {
      width: 344,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: "$spacing/3",
      cornerRadius: "$radius/lg",
      ...(look.card && { fill: "$color/background", stroke: "$color/border", strokeWidth: 1 }),
      children: [
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-agent" },
        {
          type: "frame",
          id: `${id}-content`,
          name: "Content",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            {
              type: "frame",
              id: `${id}-head`,
              name: "Agent and status",
              width: "fill_container",
              layout: "horizontal",
              gap: "$spacing/1",
              alignItems: "center",
              children: [
                ...(working ? [{ type: "ref", id: `${id}-dots`, name: "Working dots", ref: "working-dots" }] : []),
                ...(look.glyph ? [icon(`${id}-icon`, look.glyph, 24, "$color/foreground")] : []),
                text(`${id}-agent`, "Agent", "Atlas", 13, "500", "$color/foreground", { lineHeight: LINE_13 }),
                text(`${id}-status`, "Status", look.status, 13, "400", look.statusColor ?? "$color/muted-foreground", {
                  textGrowth: "fixed-width",
                  width: "fill_container",
                  lineHeight: LINE_13,
                }),
              ],
            },
            {
              type: "ref",
              id: `${id}-quote`,
              name: "Reply quote",
              ref: "reply-quote",
              descendants: {
                "reply-quote-author": { content: look.quote[0] },
                "reply-quote-excerpt": { content: look.quote[1] },
              },
            },
            text(`${id}-meta`, "Meta", look.meta, 12, "400", "$color/muted-foreground", {
              textGrowth: "fixed-width",
              width: "fill_container",
              lineHeight: LINE_12,
            }),
            ...(look.steps
              ? [
                  {
                    type: "frame",
                    id: `${id}-steps`,
                    name: "Steps",
                    layout: "vertical",
                    gap: "$spacing/2",
                    children: look.steps.map(([kind, label], i) => ({
                      type: "ref",
                      id: `${id}-step-${i + 1}`,
                      name: "Run step",
                      ref: `run-step-${kind}`,
                      descendants: { [`run-step-${kind}-label`]: { content: label } },
                    })),
                  },
                ]
              : []),
            {
              type: "frame",
              id: `${id}-actions`,
              name: "Actions",
              layout: "horizontal",
              gap: "$spacing/4",
              children: look.actions.map((label, i) => link(`${id}-action-${i + 1}`, `Action / ${label}`, label)),
            },
          ],
        },
      ],
    },
  );
});

// The Activity panel as the Room queue, grouped by state with Needs attention on top; a group without items is not
// shown. Epic 1: every mention is its own run, so Queued never appears. Epic 4: one queue per agent, cancel only.
const QUEUE_NOVA = {
  "avatar-agent-initials": { content: "NV" },
  "activity-item-working-agent": { content: "Nova" },
  "activity-item-working-status": { content: "· searching the Library · 0:06" },
  "activity-item-working-quote/reply-quote-author": { content: "Alex" },
  "activity-item-working-quote/reply-quote-excerpt": { content: "draft the review agenda" },
  "activity-item-working-meta": { content: "Asked at 9:15 · step 1 of up to 12" },
};

const QUEUE_SECOND = {
  "activity-item-queued-status": { content: "· 2nd in line" },
  "activity-item-queued-quote/reply-quote-author": { content: "Alex" },
  "activity-item-queued-quote/reply-quote-excerpt": { content: "compare pricing with the last launch" },
  "activity-item-queued-meta": { content: "Asked at 9:17" },
};

const queueLook = {
  "Epic 1": [
    ["Working", null, [["Working"], ["Working", QUEUE_NOVA]]],
    ["Done today", null, [["Done"]]],
  ],
  "Epic 4": [
    ["Working", null, [["Working"]]],
    ["Queued", "· Atlas takes them in order", [["Queued"], ["Queued", QUEUE_SECOND]]],
    ["Done today", null, [["Done"]]],
  ],
  Stopped: [
    ["Needs attention", null, [["Stopped"]]],
    ["Done today", null, [["Done"]]],
  ],
  Failed: [
    ["Needs attention", null, [["Failed"]]],
    ["Done today", null, [["Done"]]],
  ],
};

export const queues = Object.entries(queueLook).map(([queue, groups]) => {
  const id = `activity-queue-${queue.toLowerCase().replace(" ", "-")}`;
  return component(
    id,
    "Work",
    "Activity queue",
    { Queue: queue },
    {
      width: 344,
      layout: "vertical",
      gap: "$spacing/6",
      children: groups.map(([group, hint, items]) => {
        const gid = `${id}-${group.toLowerCase().replace(" ", "-")}`;
        return {
          type: "frame",
          id: gid,
          name: `Group / ${group}`,
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/2",
          children: [
            {
              type: "frame",
              id: `${gid}-header`,
              name: "Group header",
              layout: "horizontal",
              gap: "$spacing/2",
              children: [
                text(`${gid}-label`, "Label", group, 12, "500", "$color/foreground", { lineHeight: LINE_12 }),
                text(`${gid}-count`, "Count", String(items.length), 12, "400", "$color/muted-foreground", {
                  lineHeight: LINE_12,
                }),
                ...(hint
                  ? [text(`${gid}-hint`, "Hint", hint, 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 })]
                  : []),
              ],
            },
            ...items.map(([state, overrides], i) => ({
              type: "ref",
              id: `${gid}-item-${i + 1}`,
              name: "Activity queue item",
              ref: itemId(state),
              width: "fill_container",
              ...(overrides && {
                descendants: Object.fromEntries(
                  Object.entries(overrides).map(([key, value]) => [
                    key.startsWith("avatar") ? `${itemId(state)}-avatar/${key}` : key,
                    value,
                  ]),
                ),
              }),
            })),
          ],
        };
      }),
    },
  );
});

// The Activity tab of Work / Side panel header (Figma 364:14991). The app has no Metis or Context panel yet, so, as in
// Active=Members, only the tabs that exist are drawn: Members, inactive, and Activity.
export const activityHeader = component(
  "side-panel-header-activity",
  "Work",
  "Side panel header",
  { Active: "Activity" },
  {
    width: 344,
    height: 52,
    layout: "horizontal",
    gap: "$spacing/2",
    alignItems: "center",
    children: [
      {
        type: "frame",
        id: "side-panel-header-activity-members",
        name: "Members",
        layout: "horizontal",
        padding: "$spacing/2",
        alignItems: "center",
        cornerRadius: "$radius/lg",
        children: [icon("side-panel-header-activity-members-icon", "users", 18, "$color/muted-foreground")],
      },
      {
        type: "frame",
        id: "side-panel-header-activity-tab",
        name: "Tab",
        height: 36,
        layout: "horizontal",
        gap: "$spacing/2",
        padding: [0, "$spacing/2"],
        alignItems: "center",
        cornerRadius: "$radius/lg",
        fill: "$color/muted",
        children: [
          icon("side-panel-header-activity-icon", "bot", 18, "$color/foreground"),
          text("side-panel-header-activity-label", "Label", "Activity", 14, "400", "$color/foreground"),
        ],
      },
      { type: "frame", id: "side-panel-header-activity-spacer", name: "Spacer", width: "fill_container", height: 1 },
      {
        type: "ref",
        id: "side-panel-header-activity-close",
        name: "Close",
        ref: "button-ghost-icon",
        descendants: { "button-ghost-icon-glyph": { icon: "x", name: "Icon / Lucide / x" } },
      },
    ],
  },
);

// #90: the header above the work area, a faithful copy of work-header.tsx in production. Same height and place in
// and out of a Room: Context=Work is the title alone, with an Action a screen may turn on (the New agent of
// Library → Agents); Context=Room adds who else has the Room open (Online=Yes: three faces and the excess, #138), the
// rename of an admin (Rename=Yes, #115) and Members (#14). The icon buttons are the shadcn ghost `size="icon"` of
// production: 36 px, the glyph in primary. 952 wide: the Room column of a 1280 px window.
const headerVariants = [
  ["Work", "No", "No"],
  ["Room", "Yes", "Yes"],
  ["Room", "Yes", "No"],
  ["Room", "No", "Yes"],
  ["Room", "No", "No"],
];

const headerButton = (id, name, glyph) => ({
  type: "ref",
  id,
  name,
  ref: "button-ghost-icon",
  width: 36,
  height: 36,
  descendants: {
    "button-ghost-icon-glyph": { icon: glyph, name: `Icon / Lucide / ${glyph}`, fill: "$color/primary" },
  },
});

export const workHeaders = headerVariants.map(([context, rename, online]) => {
  const id = `work-header-${context}${context === "Room" ? `-rename-${rename}-online-${online}` : ""}`.toLowerCase();
  const room = context === "Room";
  const faces = ["AN", "BL", "MC"].map((initials, i) => ({
    type: "ref",
    id: `${id}-face-${i + 1}`,
    name: "Avatar",
    ref: "avatar-person-online",
    descendants: { "avatar-person-online-initials": { content: initials } },
  }));
  return component(
    id,
    "Work",
    "Header",
    { Context: context, Rename: rename, Online: online },
    {
      width: 952,
      height: 52,
      layout: "horizontal",
      gap: "$spacing/3",
      alignItems: "center",
      fill: "$color/background",
      children: [
        text(`${id}-title`, "Title", room ? "launch-plan" : "Work", 18, "600", "$color/foreground", {
          textGrowth: "fixed-width",
          width: "fill_container",
          lineHeight: 1.5,
        }),
        ...(room
          ? [
              ...(online === "Yes"
                ? [
                    {
                      type: "frame",
                      id: `${id}-online`,
                      name: "Online",
                      layout: "horizontal",
                      gap: "$spacing/1",
                      alignItems: "center",
                      children: [
                        ...faces,
                        {
                          type: "frame",
                          id: `${id}-more`,
                          name: "More",
                          width: 32,
                          height: 32,
                          layout: "horizontal",
                          justifyContent: "center",
                          alignItems: "center",
                          cornerRadius: "$radius/full",
                          fill: "$color/secondary",
                          children: [text(`${id}-more-count`, "Count", "+2", 12, "400", "$color/foreground")],
                        },
                      ],
                    },
                  ]
                : []),
              ...(rename === "Yes" ? [headerButton(`${id}-rename`, "Rename Room", "pencil")] : []),
              headerButton(`${id}-members`, "Members", "users"),
            ]
          : [
              {
                type: "ref",
                id: `${id}-action`,
                name: "Action",
                ref: "button-default",
                enabled: false,
                descendants: {
                  "button-default-leading": { enabled: true },
                  "button-default-label": { content: "New agent" },
                },
              },
            ]),
      ],
    },
  );
});

// #242 (proposal, founder's acceptance pending): the Collections tab of the side panel, as Active=Activity: Members,
// inactive, then Collections (design/242-room-collections/).
const collectionsHeader = component(
  "side-panel-header-collections",
  "Work",
  "Side panel header",
  { Active: "Collections" },
  {
    width: 312,
    height: 52,
    layout: "horizontal",
    gap: "$spacing/2",
    alignItems: "center",
    children: [
      {
        type: "frame",
        id: "side-panel-header-collections-members",
        name: "Members",
        layout: "horizontal",
        padding: "$spacing/2",
        alignItems: "center",
        cornerRadius: "$radius/lg",
        children: [icon("side-panel-header-collections-members-icon", "users", 18, "$color/muted-foreground")],
      },
      {
        type: "frame",
        id: "side-panel-header-collections-tab",
        name: "Tab",
        height: 36,
        layout: "horizontal",
        gap: "$spacing/2",
        padding: [0, "$spacing/2"],
        alignItems: "center",
        cornerRadius: "$radius/lg",
        fill: "$color/muted",
        children: [
          icon("side-panel-header-collections-icon", "layers", 18, "$color/foreground"),
          text("side-panel-header-collections-label", "Label", "Collections", 14, "400", "$color/foreground"),
        ],
      },
      { type: "frame", id: "side-panel-header-collections-spacer", name: "Spacer", width: "fill_container", height: 1 },
      {
        type: "ref",
        id: "side-panel-header-collections-close",
        name: "Close",
        ref: "button-ghost-icon",
        descendants: { "button-ghost-icon-glyph": { icon: "x", name: "Icon / Lucide / x" } },
      },
    ],
  },
);

// #242: the rows of Work; the areas after it in build-lib.mjs move down, and nothing above them moves.
export const rows = [[collectionsHeader]];

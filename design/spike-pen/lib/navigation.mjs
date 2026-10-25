import { component, icon, LINE_12, text } from "./nodes.mjs";

// A Room in the sidebar's list: Selected is the Room open; Mentioned=Yes puts the "@" of a mention not seen yet.
// #176 (proposal, founder's acceptance pending): Working=Yes puts the working dots after the name while an agent has a
// run in that Room, in the sidebar's own colour so they read on the dark surface. With both, the dots come first and
// the "@" keeps the right edge it has alone: the mention asks for the person, the dots only report.
export const roomItems = ["Default", "Selected"].flatMap((state) =>
  [
    ["No", "No"],
    ["Yes", "No"],
    ["No", "Yes"],
    ["Yes", "Yes"],
  ].map(([mentioned, working]) => {
    const kind =
      [mentioned === "Yes" && "mentioned", working === "Yes" && "working"].filter(Boolean).join("-") || "plain";
    const id = `room-item-${state}-${kind}`.toLowerCase();
    return component(
      id,
      "Navigation",
      "Room item",
      { State: state, Mentioned: mentioned, Working: working },
      {
        width: 240,
        height: 36,
        layout: "horizontal",
        gap: "$spacing/2",
        padding: "$spacing/2",
        alignItems: "center",
        cornerRadius: "$radius/lg",
        ...(state === "Selected" && { fill: "$color/sidebar-accent" }),
        children: [
          icon(`${id}-icon`, "hash", 18, "$color/sidebar-foreground"),
          text(
            `${id}-name`,
            "Name",
            "launch-plan",
            13,
            state === "Selected" ? "500" : "400",
            "$color/sidebar-foreground",
            {
              textGrowth: "fixed-width",
              width: "fill_container",
            },
          ),
          ...(working === "Yes"
            ? [
                {
                  type: "ref",
                  id: `${id}-dots`,
                  name: "Working dots",
                  ref: "working-dots",
                  descendants: Object.fromEntries(
                    [1, 2, 3].map((n) => [`working-dots-dot-${n}`, { fill: "$color/sidebar-foreground" }]),
                  ),
                },
              ]
            : []),
          ...(mentioned === "Yes" ? [text(`${id}-mention`, "Mention", "@", 13, "600", "$color/sidebar-primary")] : []),
        ],
      },
    );
  }),
);

// #179 (proposal, founder's acceptance pending): "Skip to conversation", the first Tab stop of a Room. Hidden until it
// has the focus, so the only state drawn is Focused: the Outline button's border and fill, the field's ring stroke,
// and the shadcn focus ring (`ring-ring/50`, 3 px). It sits over the
// top left corner of the sidebar, 12 px from each edge (design/179-skip-link/).
export const skipLink = component(
  "skip-link-focused",
  "Navigation",
  "Skip link",
  { State: "Focused" },
  {
    // The ring is an outer stroke on the component and the border an inner one on its child: a node has one stroke,
    // and a pen.dev shadow has no spread.
    height: 38,
    layout: "horizontal",
    cornerRadius: "$radius/lg",
    stroke: "$color/ring-50",
    strokeWidth: 3,
    strokeAlignment: "outer",
    children: [
      {
        type: "frame",
        id: "skip-link-focused-box",
        name: "Box",
        height: "fill_container",
        layout: "horizontal",
        padding: [0, "$spacing/3"],
        alignItems: "center",
        cornerRadius: "$radius/lg",
        fill: "$color/background",
        stroke: "$color/ring",
        strokeWidth: 1,
        strokeAlignment: "inner",
        children: [text("skip-link-focused-label", "Label", "Skip to conversation", 13, "500", "$color/foreground")],
      },
    ],
  },
);

// #180 (proposal, founder's acceptance pending): the person at the foot of the sidebar, as the trigger of their menu.
// The menu itself is a popover of Overlay / Menu item in the screen, as the row menus of members.pen. The chevrons
// say it opens; Open keeps the hover fill of a sidebar item while the menu is up (design/180-profile-menu/).
export const profileButtons = ["Default", "Open"].map((state) => {
  const id = `profile-button-${state}`.toLowerCase();
  return component(
    id,
    "Navigation",
    "Profile button",
    { State: state },
    {
      width: 240,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: "$spacing/2",
      alignItems: "center",
      cornerRadius: "$radius/lg",
      ...(state === "Open" && { fill: "$color/sidebar-accent" }),
      children: [
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-person" },
        text(`${id}-name`, "Name", "Ana Souza", 13, "500", "$color/sidebar-foreground", {
          textGrowth: "fixed-width",
          width: "fill_container",
        }),
        icon(`${id}-chevrons`, "chevrons-up-down", 16, "$color/sidebar-foreground"),
      ],
    },
  );
});

// #89: the sidebar as it is in production (apps/web, app-sidebar.tsx), copied, not redesigned. The sizes are the
// ones the running app measures; the texts keep its line heights (13/19.5, 12/18, 11/17).
// One link of the sidebar: a page of Manage, and the row of a Room in production (the "@" of a mention follows the
// label there). Active is the page or the Room open, in the sidebar's primary colour.
// #91: Mentioned and Working are axes added after these two, which keep their ids and drawing as Mentioned=No,
// Working=No (the variants with a signal are `navRoomItems`, below); #380 added Approval the same way.
const navItems = ["Default", "Active"].map((state) => {
  const id = `nav-item-${state.toLowerCase()}`;
  const color = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-foreground";
  return component(
    id,
    "Navigation",
    "Item",
    { State: state, Mentioned: "No", Working: "No", Approval: "No" },
    {
      width: 240,
      height: 36,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: "$spacing/2",
      alignItems: "center",
      cornerRadius: "$radius/lg",
      ...(state === "Active" && { fill: "$color/sidebar-primary" }),
      children: [
        icon(`${id}-icon`, "users", 20, color),
        text(`${id}-label`, "Label", "Members", 13, "500", color, {
          lineHeight: 1.5,
          textGrowth: "fixed-width",
          width: "fill_container",
        }),
      ],
    },
  );
});

// #91: the signals a Room of the list carries after its name. Mentioned=Yes is the "@" of a mention not seen yet,
// copied from the app (13 SemiBold, `sidebar-primary`). Working=Yes is the working dots of #176 while an agent has a
// run in that Room; with both, the dots come first and the "@" keeps the right edge it has alone, as #176 drew them.
// On State=Active both take `sidebar-primary-foreground`: the app's `sidebar-primary` "@" would vanish on the
// `sidebar-primary` fill (new drawing, founder's acceptance pending).
// #380 (proposal, founder's acceptance pending): Approval=Yes is "Approval needed" while the Room has a pending
// approval, for every active member (epic #4, P12). It says only that there is one: never the agent, the Tool or what
// it would do. A pill between the dots and the "@", which keeps the right edge; on Active, the colours swap.
const roomItem = (state, mentioned, working, approval) => {
  const kind = [mentioned === "Yes" && "mentioned", working === "Yes" && "working", approval === "Yes" && "approval"]
    .filter(Boolean)
    .join("-");
  const id = `nav-item-${state.toLowerCase()}-${kind}`;
  const color = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-foreground";
  const signal = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-primary";
  const onSignal = state === "Active" ? "$color/sidebar-primary" : "$color/sidebar-primary-foreground";
  const label = text(`${id}-label`, "Label", "Launch plan", 13, "500", color, {
    lineHeight: 1.5,
    textGrowth: "fixed-width",
    width: "fill_container",
  });
  return component(
    id,
    "Navigation",
    "Item",
    { State: state, Mentioned: mentioned, Working: working, Approval: approval },
    {
      width: 240,
      height: 36,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: "$spacing/2",
      alignItems: "center",
      cornerRadius: "$radius/lg",
      ...(state === "Active" && { fill: "$color/sidebar-primary" }),
      children: [
        icon(`${id}-icon`, "hash", 20, color),
        ...(approval === "Yes"
          ? [
              // With the pill, a name can be cut: the code truncates it on one line; the drawing clips the line.
              {
                type: "frame",
                id: `${id}-label-line`,
                name: "Label line",
                width: "fill_container",
                height: 20,
                layout: "vertical",
                clip: true,
                children: [label],
              },
            ]
          : [label]),
        ...(working === "Yes"
          ? [
              {
                type: "ref",
                id: `${id}-dots`,
                name: "Working dots",
                ref: "working-dots",
                descendants: Object.fromEntries([1, 2, 3].map((n) => [`working-dots-dot-${n}`, { fill: color }])),
              },
            ]
          : []),
        ...(approval === "Yes"
          ? [
              {
                type: "frame",
                id: `${id}-approval`,
                name: "Approval needed",
                layout: "horizontal",
                padding: ["$spacing/0.5", "$spacing/1.5"],
                alignItems: "center",
                cornerRadius: "$radius/full",
                fill: signal,
                children: [text(`${id}-approval-label`, "Label", "Approval needed", 11, "500", onSignal)],
              },
            ]
          : []),
        ...(mentioned === "Yes"
          ? [text(`${id}-mention`, "Mention", "@", 13, "600", signal, { lineHeight: 20 / 13 })]
          : []),
      ],
    },
  );
};

const navRoomItems = ["Default", "Active"].flatMap((state) =>
  [
    ["Yes", "No"],
    ["No", "Yes"],
    ["Yes", "Yes"],
  ].map(([mentioned, working]) => roomItem(state, mentioned, working, "No")),
);

// #380: the Rooms with a pending approval, with or without the other two signals.
const approvalItems = ["Default", "Active"].flatMap((state) =>
  [
    ["No", "No"],
    ["Yes", "No"],
    ["No", "Yes"],
    ["Yes", "Yes"],
  ].map(([mentioned, working]) => roomItem(state, mentioned, working, "Yes")),
);

// #91: the list of Rooms of Work and Library, as the app draws it under the workspace (room-list.tsx), copied, not
// redesigned: "Rooms" with the "+" of New room, then a Navigation / Item for each Room. Rooms=Empty says "No Rooms
// yet", neutral on purpose (#108); Loading is the skeleton of one row, Error the message the list could not load
// with, in the 12/16 of the app. Some has Launch plan open; the signals are variants of the Item.
const roomLists = ["Some", "Empty", "Loading", "Error"].map((state) => {
  const id = `room-list-${state.toLowerCase()}`;
  const body = {
    Some: () => ({
      type: "frame",
      id: `${id}-rooms`,
      name: "Rooms",
      width: "fill_container",
      layout: "vertical",
      gap: "$spacing/1",
      children: [
        ["Weekly sync", "Default"],
        ["Launch plan", "Active"],
        ["General", "Default"],
      ].map(([name, itemState], i) => ({
        type: "ref",
        id: `${id}-room-${i + 1}`,
        name: `Item / ${name}`,
        ref: `nav-item-${itemState.toLowerCase()}`,
        width: "fill_container",
        descendants: {
          [`nav-item-${itemState.toLowerCase()}-icon`]: { icon: "hash", name: "Icon / Lucide / hash" },
          [`nav-item-${itemState.toLowerCase()}-label`]: { content: name },
        },
      })),
    }),
    // The app keeps the list, empty and 0 tall, after the text: it takes the 4 px of the gap.
    Empty: () => [
      text(`${id}-no-rooms`, "No Rooms", "No Rooms yet", 12, "400", "$color/sidebar-foreground-64", {
        lineHeight: LINE_12,
      }),
      { type: "frame", id: `${id}-rooms`, name: "Rooms", width: "fill_container", height: 0 },
    ],
    Loading: () => ({
      type: "frame",
      id: `${id}-skeleton`,
      name: "Skeleton",
      width: "fill_container",
      height: 36,
      cornerRadius: "$radius/md",
      fill: "$color/sidebar-accent",
    }),
    Error: () =>
      text(`${id}-error`, "Error", "Could not reach the API.", 12, "400", "$color/sidebar-foreground", {
        lineHeight: 16 / 12,
      }),
  }[state];
  return component(
    id,
    "Navigation",
    "Room list",
    { State: state },
    {
      width: 240,
      layout: "vertical",
      gap: "$spacing/1",
      children: [
        {
          type: "frame",
          id: `${id}-head`,
          name: "Head",
          width: "fill_container",
          height: 24,
          layout: "horizontal",
          alignItems: "center",
          children: [
            text(`${id}-label`, "Label", "Rooms", 12, "400", "$color/sidebar-foreground", {
              lineHeight: LINE_12,
              textGrowth: "fixed-width",
              width: "fill_container",
            }),
            {
              type: "frame",
              id: `${id}-new-room`,
              name: "New room",
              width: 24,
              height: 24,
              layout: "horizontal",
              justifyContent: "center",
              alignItems: "center",
              cornerRadius: "$radius/md",
              children: [icon(`${id}-new-room-icon`, "plus", 24, "$color/sidebar-foreground")],
            },
          ],
        },
        body(),
      ].flat(),
    },
  );
});

// The whole sidebar, as an Owner sees it (a member has no Manage: the screen turns `-area-manage` off). Area is the
// area open, the only one whose button shows its name; Rooms=Empty says "No Rooms yet" under the label. Manage lists
// its pages instead of the Rooms, so it has only Rooms=Some. Work has a Room open; Library and Manage → Members open
// a page, so in Library no Room is active.
const AREAS = [
  ["Work", "panels-top-left"],
  ["Library", "library"],
  ["Manage", "settings-2"],
];

const sidebarVariants = [
  ["Work", "Some"],
  ["Work", "Empty"],
  ["Library", "Some"],
  ["Library", "Empty"],
  ["Manage", "Some"],
];

const navItemRef = (id, name, state, glyph, label) => ({
  type: "ref",
  id,
  name,
  ref: `nav-item-${state.toLowerCase()}`,
  width: "fill_container",
  descendants: {
    [`nav-item-${state.toLowerCase()}-icon`]: { icon: glyph, name: `Icon / Lucide / ${glyph}` },
    [`nav-item-${state.toLowerCase()}-label`]: { content: label },
  },
});

const groupLabel = (id, content) =>
  text(id, "Label", content, 12, "400", "$color/sidebar-foreground", {
    lineHeight: LINE_12,
    textGrowth: "fixed-width",
    width: "fill_container",
  });

const appSidebars = sidebarVariants.map(([area, rooms]) => {
  const id = `app-sidebar-${area}-${rooms}`.toLowerCase();
  const areaButton = ([name, glyph]) =>
    name === area
      ? {
          type: "frame",
          id: `${id}-area-${name.toLowerCase()}`,
          name,
          // w-31 for Work and Library; Manage grows with its padding (px-3), as the code draws it.
          ...(name === "Manage" ? { padding: [0, "$spacing/3"] } : { width: 124, padding: [0, "$spacing/4"] }),
          height: 40,
          layout: "horizontal",
          gap: "$spacing/2",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/lg",
          fill: "$color/secondary",
          children: [
            icon(`${id}-area-${name.toLowerCase()}-icon`, glyph, 20, "$color/foreground"),
            text(`${id}-area-${name.toLowerCase()}-label`, "Label", name, 13, "500", "$color/foreground", {
              lineHeight: 1.5,
            }),
          ],
        }
      : {
          type: "frame",
          id: `${id}-area-${name.toLowerCase()}`,
          name,
          width: 40,
          height: 40,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/lg",
          children: [icon(`${id}-area-${name.toLowerCase()}-icon`, glyph, 20, "$color/sidebar-foreground")],
        };
  const roomsGroup = [
    {
      type: "frame",
      id: `${id}-rooms-head`,
      name: "Head",
      width: "fill_container",
      height: 24,
      layout: "horizontal",
      alignItems: "center",
      children: [
        groupLabel(`${id}-rooms-label`, "Rooms"),
        {
          type: "frame",
          id: `${id}-new-room`,
          name: "New room",
          width: 24,
          height: 24,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/md",
          children: [icon(`${id}-new-room-icon`, "plus", 24, "$color/sidebar-foreground")],
        },
      ],
    },
    rooms === "Empty"
      ? text(`${id}-no-rooms`, "No Rooms", "No Rooms yet", 12, "400", "$color/sidebar-foreground-64", {
          lineHeight: LINE_12,
        })
      : {
          type: "frame",
          id: `${id}-rooms-list`,
          name: "Rooms",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            ["Weekly sync", "Default"],
            ["Launch plan", area === "Work" ? "Active" : "Default"],
            ["General", "Default"],
          ].map(([name, state], i) => navItemRef(`${id}-room-${i + 1}`, `Item / ${name}`, state, "hash", name)),
        },
  ];
  const manageGroup = [
    groupLabel(`${id}-manage-label`, "Manage"),
    {
      type: "frame",
      id: `${id}-manage-list`,
      name: "Pages",
      width: "fill_container",
      layout: "vertical",
      gap: "$spacing/1",
      children: [
        ["Members", "users", "Active"],
        ["All rooms", "messages-square", "Default"],
        ["Runs", "activity", "Default"],
      ].map(([name, glyph, state], i) => navItemRef(`${id}-page-${i + 1}`, `Item / ${name}`, state, glyph, name)),
    },
  ];
  return component(
    id,
    "Navigation",
    "AppSidebar",
    { Area: area, Rooms: rooms },
    {
      width: 272,
      height: 900,
      layout: "vertical",
      gap: "$spacing/4",
      padding: "$spacing/4",
      fill: "$color/sidebar",
      // The border-r of the code: a stroke on the right edge only.
      stroke: "$color/sidebar-border",
      strokeWidth: { right: 1 },
      strokeAlignment: "inner",
      children: [
        {
          type: "frame",
          id: `${id}-header`,
          name: "Header",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/4",
          children: [
            {
              type: "ref",
              id: `${id}-wordmark`,
              name: "Wordmark",
              ref: "wordmark-ivory",
              // The sidebar sets the wordmark on a 44 px line (leading-11), not the 1.02 of the brand pages.
              descendants: { "wordmark-ivory-text": { lineHeight: 44 / 38 } },
            },
            {
              type: "frame",
              id: `${id}-areas`,
              name: "Areas",
              layout: "horizontal",
              gap: "$spacing/1",
              children: AREAS.map(areaButton),
            },
            {
              type: "frame",
              id: `${id}-workspace`,
              name: "Workspace",
              width: "fill_container",
              height: 44,
              layout: "horizontal",
              gap: "$spacing/2",
              padding: "$spacing/2",
              alignItems: "center",
              cornerRadius: "$radius/lg",
              fill: "$color/sidebar-accent",
              stroke: "$color/sidebar-border",
              strokeWidth: 1,
              strokeAlignment: "inner",
              children: [
                {
                  type: "frame",
                  id: `${id}-workspace-mark`,
                  name: "Mark",
                  width: 24,
                  layout: "horizontal",
                  justifyContent: "center",
                  alignItems: "center",
                  cornerRadius: "$radius/md",
                  fill: "$color/secondary",
                  children: [
                    text(`${id}-workspace-initials`, "Initials", "AC", 11, "400", "$color/foreground", {
                      lineHeight: 17 / 11,
                    }),
                  ],
                },
                text(`${id}-workspace-name`, "Name", "Acme", 13, "500", "$color/sidebar-foreground", {
                  lineHeight: 1.5,
                  textGrowth: "fixed-width",
                  width: "fill_container",
                }),
              ],
            },
          ],
        },
        {
          type: "frame",
          id: `${id}-content`,
          name: "Content",
          width: "fill_container",
          height: "fill_container",
          layout: "vertical",
          gap: "$spacing/1",
          children: area === "Manage" ? manageGroup : roomsGroup,
        },
        {
          type: "frame",
          id: `${id}-footer`,
          name: "Footer",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/2",
          children: [
            {
              type: "ref",
              id: `${id}-profile`,
              name: "Profile button",
              ref: "profile-button-default",
              width: "fill_container",
              descendants: {
                "profile-button-default-avatar/avatar-person-initials": { content: "AL" },
                "profile-button-default-name": { content: "Ana Lima" },
              },
            },
          ],
        },
      ],
    },
  );
});

export const rows = [
  // #89: the AppSidebar is 900 tall, so it takes three rows.
  navItems,
  appSidebars,
  [],
  [],
  // #91: below everything else, so no component above moves.
  navRoomItems,
  roomLists,
  // #380: below everything else in Navigation; the areas after it move down, and nothing above them moves.
  approvalItems,
];

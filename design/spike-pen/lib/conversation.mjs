import { avatar, component, icon, LINE_12, LINE_13, link, text } from "./nodes.mjs";

const statusText = { Sending: "Sending…", "Not sent": "Not sent · Try again" };

// #176: Actor follows the Figma set approved in #111 (Actor=Self|Person|Agent); Side stays for the existing screens.
export const bubbles = [
  ["Start", "Default"],
  ["End", "Default"],
  ["End", "Sending"],
  ["End", "Not sent"],
  // #17: a message that mentions the person reading it, ringed with the primary color.
  ["Start", "Mentions you"],
].map(([side, state]) => {
  const id = `message-${side}-${state}`.toLowerCase().replaceAll(" ", "-");
  const bubble = {
    type: "frame",
    id: `${id}-bubble`,
    name: "Bubble",
    width: 540,
    layout: "vertical",
    gap: "$spacing/2",
    padding: ["$spacing/3", "$spacing/4.5"],
    cornerRadius: "$radius/2xl",
    fill: side === "End" ? "$color/secondary" : "$color/muted",
    ...((state === "Sending" || state === "Not sent") && { opacity: 0.7 }),
    ...(state === "Mentions you" && { stroke: "$color/primary", strokeWidth: 1 }),
    children: [
      ...(side === "Start" ? [text(`${id}-author`, "Author", "Ana", 13, "500", "$color/foreground")] : []),
      text(`${id}-text`, "Text", "Message text", 14, "400", "$color/foreground", {
        textGrowth: "fixed-width",
        width: "fill_container",
        lineHeight: 1.5,
      }),
    ],
  };
  const column = {
    type: "frame",
    id: `${id}-column`,
    name: "Column",
    layout: "vertical",
    gap: "$spacing/1",
    alignItems: side === "End" ? "end" : "start",
    children: [
      bubble,
      ...(statusText[state] === undefined
        ? []
        : [text(`${id}-status`, "Status", statusText[state], 12, "400", "$color/muted-foreground")]),
    ],
  };
  const avatarNode = avatar(`${id}-avatar`);
  return component(
    id,
    "Conversation",
    "Message bubble",
    { Side: side, State: state, Actor: side === "End" ? "Self" : "Person" },
    {
      layout: "horizontal",
      gap: "$spacing/2",
      ...(side === "End" && { justifyContent: "end" }),
      children: side === "Start" ? [avatarNode, column] : [column, avatarNode],
    },
  );
});

// A change of members in the conversation: one discreet centered line, its icon telling the kind of change.
const systemGlyph = {
  Added: ["user-plus", "Ana Souza added Bruno Lima"],
  Removed: ["user-minus", "Ana Souza removed Bruno Lima"],
  Left: ["log-out", "Bruno Lima left the Room"],
  Promoted: ["shield-plus", "Bruno Lima is now an admin"],
  Demoted: ["shield-minus", "Bruno Lima is no longer an admin"],
};

export const systemLines = Object.entries(systemGlyph).map(([event, [glyph, line]]) => {
  const id = `system-line-${event.toLowerCase()}`;
  return component(
    id,
    "Conversation",
    "System line",
    { Event: event },
    {
      width: 720,
      layout: "horizontal",
      gap: "$spacing/1.5",
      padding: ["$spacing/1", 0],
      alignItems: "center",
      justifyContent: "center",
      children: [
        icon(`${id}-icon`, glyph, 14, "$color/muted-foreground"),
        text(`${id}-text`, "Text", line, 12, "400", "$color/muted-foreground"),
      ],
    },
  );
});

// Who is typing, above the composer, after Conversation / Working line (Placement=Inline): the pulsing dots, the
// names in Medium and the rest muted. From three people on, two names and how many others, so the line never wraps.
const typingWords = {
  One: [
    ["name", "Ana Souza"],
    ["rest", "is typing…"],
  ],
  Two: [
    ["name", "Ana Souza"],
    ["rest", "and"],
    ["name", "Bruno Lima"],
    ["rest", "are typing…"],
  ],
  Many: [
    ["name", "Ana Souza,"],
    ["name", "Bruno Lima"],
    ["rest", "and"],
    ["name", "3 others"],
    ["rest", "are typing…"],
  ],
};

export const typingLines = Object.entries(typingWords).map(([count, words]) => {
  const id = `typing-line-${count.toLowerCase()}`;
  return component(
    id,
    "Conversation",
    "Typing line",
    { Count: count },
    {
      layout: "horizontal",
      gap: "$spacing/1",
      alignItems: "center",
      children: [
        {
          type: "frame",
          id: `${id}-dots`,
          name: "Working dots",
          layout: "horizontal",
          gap: "$spacing/1",
          padding: [0, "$spacing/1"],
          alignItems: "center",
          // The dots pulse one after the other; the drawing freezes them at three steps of the pulse.
          children: [1, 0.6, 0.3].map((opacity, i) => ({
            type: "frame",
            id: `${id}-dot-${i + 1}`,
            name: "Dot",
            width: 6,
            height: 6,
            cornerRadius: "$radius/full",
            fill: "$color/muted-foreground",
            opacity,
          })),
        },
        ...words.map(([kind, content], i) =>
          text(
            `${id}-word-${i + 1}`,
            kind === "name" ? "Name" : "Text",
            content,
            13,
            kind === "name" ? "500" : "400",
            kind === "name" ? "$color/foreground" : "$color/muted-foreground",
          ),
        ),
      ],
    },
  );
});

// Three dots that read as "working…". In code they pulse in sequence (1.2 s loop); with reduced motion they stay still.
export const workingDots = component(
  "working-dots",
  "Conversation",
  "Working dots",
  { State: "Default" },
  {
    layout: "horizontal",
    gap: "$spacing/1",
    alignItems: "center",
    children: [1, 0.55, 0.25].map((opacity, i) => ({
      type: "frame",
      id: `working-dots-dot-${i + 1}`,
      name: "Dot",
      width: 5,
      height: 5,
      cornerRadius: "$radius/full",
      fill: "$color/muted-foreground",
      opacity,
    })),
  },
);

export const stepPulse = component(
  "step-pulse",
  "Conversation",
  "Step pulse",
  { State: "Default" },
  {
    width: 14,
    height: 14,
    layout: "none",
    children: [
      {
        type: "frame",
        id: "step-pulse-halo",
        name: "Halo",
        x: 0,
        y: 0,
        width: 14,
        height: 14,
        cornerRadius: "$radius/full",
        fill: "$color/primary",
        opacity: 0.18,
      },
      {
        type: "frame",
        id: "step-pulse-core",
        name: "Core",
        x: 4,
        y: 4,
        width: 6,
        height: 6,
        cornerRadius: "$radius/full",
        fill: "$color/primary",
      },
    ],
  },
);

export const runSteps = ["Done", "Current"].map((state) => {
  const id = `run-step-${state.toLowerCase()}`;
  const done = state === "Done";
  return component(
    id,
    "Conversation",
    "Run step",
    { State: state },
    {
      layout: "horizontal",
      gap: "$spacing/2",
      alignItems: "center",
      children: [
        done
          ? icon(`${id}-marker`, "check", 14, "$color/muted-foreground")
          : { type: "ref", id: `${id}-marker`, name: "Marker", ref: "step-pulse" },
        text(
          `${id}-label`,
          "Label",
          "Searched the Library · 4 results",
          13,
          done ? "400" : "500",
          done ? "$color/muted-foreground" : "$color/foreground",
          { lineHeight: LINE_13 },
        ),
      ],
    },
  );
});

// The request at the top of an answer that entered after other messages; a click scrolls to the request.
export const replyQuote = component(
  "reply-quote",
  "Conversation",
  "Reply quote",
  { State: "Default" },
  {
    layout: "horizontal",
    gap: "$spacing/2",
    padding: ["$spacing/1", "$spacing/2"],
    alignItems: "center",
    cornerRadius: "$radius/sm",
    fill: "$color/muted",
    children: [
      icon("reply-quote-icon", "reply", 14, "$color/muted-foreground"),
      text("reply-quote-author", "Author", "Gabriel", 12, "500", "$color/foreground", { lineHeight: LINE_12 }),
      text("reply-quote-excerpt", "Excerpt", "summarize the launch risks", 12, "400", "$color/muted-foreground", {
        lineHeight: LINE_12,
      }),
    ],
  },
);

// The agent's message (#111): the bubble hugs its text up to 540 px, the badge follows the name, no agent version.
// A .pen frame has no maximum width, so the bubble is drawn at its maximum, 540 px like the person bubble, and the text
// wraps inside it; a screen with a short answer hugs it by setting the bubble to fit_content and the text to auto.
export const agentBubble = component(
  "message-agent-default",
  "Conversation",
  "Message bubble",
  { Side: "Start", State: "Default", Actor: "Agent" },
  {
    layout: "horizontal",
    gap: "$spacing/2",
    children: [
      {
        type: "ref",
        id: "message-agent-default-avatar",
        name: "Avatar",
        ref: "avatar-agent",
        descendants: { "avatar-agent-initials": { fill: "$color/foreground" } },
      },
      {
        type: "frame",
        id: "message-agent-default-bubble",
        name: "Bubble",
        width: 540,
        layout: "vertical",
        gap: "$spacing/2",
        padding: ["$spacing/3", "$spacing/5"],
        cornerRadius: "$radius/lg",
        fill: "$color/muted",
        children: [
          {
            type: "frame",
            id: "message-agent-default-author-row",
            name: "Author",
            layout: "horizontal",
            gap: "$spacing/2",
            alignItems: "center",
            children: [
              text("message-agent-default-author", "Author name", "Atlas", 13, "500", "$color/foreground", {
                lineHeight: LINE_13,
              }),
              { type: "ref", id: "message-agent-default-badge", name: "Agent badge", ref: "badge-agent" },
            ],
          },
          text(
            "message-agent-default-text",
            "Text",
            "Can you check the remaining risks before Thursday?",
            14,
            "400",
            "$color/foreground",
            { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_12 },
          ),
        ],
      },
    ],
  },
);

// The only sign of agent work in the conversation, one line for the whole Room, always after the last message;
// Pinned above the composer when the viewer has scrolled up. Stopped and Failed stay, for everyone in the Room, until
// someone dismisses them. View opens the Activity panel. Never written to the Room log.
const lineLook = {
  One: {
    words: [
      ["agent", "Atlas"],
      ["activity", "is reading Launch brief"],
      ["time", "· 0:18"],
    ],
  },
  Several: {
    words: [
      ["agent", "Atlas and Nova"],
      ["activity", "are working · 2 tasks"],
    ],
  },
  "With queue": {
    words: [
      ["agent", "Atlas"],
      ["activity", "is working · 2 waiting"],
    ],
  },
  Stopped: {
    glyph: ["octagon-pause", "$color/muted-foreground"],
    words: [
      ["agent", "Atlas"],
      ["activity", "stopped at the step limit · nothing was posted"],
    ],
  },
  Failed: {
    glyph: ["circle-alert", "$color/destructive"],
    words: [
      ["agent", "Atlas"],
      ["activity", "couldn't finish: Google Drive didn't respond · nothing was posted"],
    ],
  },
};

export const workingLines = ["Inline", "Pinned"].flatMap((placement) =>
  Object.entries(lineLook).map(([state, look]) => {
    const id = `working-line-${state.toLowerCase().replace(" ", "-")}-${placement.toLowerCase()}`;
    const pinned = placement === "Pinned";
    return component(
      id,
      "Conversation",
      "Working line",
      { State: state, Placement: placement },
      {
        layout: "horizontal",
        gap: "$spacing/2",
        padding: pinned ? ["$spacing/2", "$spacing/3"] : ["$spacing/1", 0],
        alignItems: "center",
        ...(pinned && {
          cornerRadius: "$radius/lg",
          fill: "$color/background",
          stroke: "$color/border",
          strokeWidth: 1,
          // Figma 380:23138: black at 6 %, 2 px down, 8 px blur. apps/web/src/index.css has no shadow token yet, so
          // the colour is the literal of the approved design (README, "Diferenças").
          effect: { type: "shadow", shadowType: "outer", color: "#0000000f", offset: { x: 0, y: 2 }, blur: 8 },
        }),
        children: [
          look.glyph
            ? icon(`${id}-icon`, look.glyph[0], 16, look.glyph[1])
            : { type: "ref", id: `${id}-dots`, name: "Working dots", ref: "working-dots" },
          {
            type: "frame",
            id: `${id}-text`,
            name: "Text",
            layout: "horizontal",
            gap: "$spacing/1",
            alignItems: "center",
            children: look.words.map(([part, content]) =>
              text(
                `${id}-${part}`,
                part[0].toUpperCase() + part.slice(1),
                content,
                13,
                part === "agent" ? "500" : "400",
                part === "agent" ? "$color/foreground" : "$color/muted-foreground",
                { lineHeight: LINE_13 },
              ),
            ),
          },
          link(`${id}-action`, "Action", "View"),
          ...(look.glyph ? [link(`${id}-dismiss`, "Dismiss", "Dismiss")] : []),
        ],
      },
    );
  }),
);

// The list of who can be mentioned, over the composer and as wide as it: agents first, then people; a line says when
// the Room has no agent to mention; "View Room members" at the foot.
const mentionList = (state, note, rows) => {
  const id = `mention-list-${state}`.toLowerCase().replaceAll(" ", "-");
  const option = (n, kind, active, name, initials) => ({
    type: "ref",
    id: `${id}-option-${n}`,
    name: "Option",
    ref: `mention-option-${kind}-${active ? "active" : "default"}`,
    width: "fill_container",
    descendants: {
      [`mention-option-${kind}-${active ? "active" : "default"}-name`]: { content: name },
      [`mention-option-${kind}-${active ? "active" : "default"}-avatar/avatar-${kind}-initials`]: { content: initials },
    },
  });
  const options = rows.map((row, i) => option(i + 1, ...row));
  return component(
    id,
    "Conversation",
    "Mention list",
    { State: state },
    {
      width: 720,
      layout: "vertical",
      cornerRadius: "$radius/lg",
      fill: "$color/popover",
      stroke: "$color/border",
      strokeWidth: 1,
      children: [
        {
          type: "frame",
          id: `${id}-options`,
          name: "Options",
          width: "fill_container",
          layout: "vertical",
          padding: "$spacing/1",
          children: [
            ...(note
              ? [
                  {
                    type: "frame",
                    id: `${id}-note`,
                    name: "Note",
                    width: "fill_container",
                    padding: ["$spacing/2", "$spacing/3"],
                    children: [text(`${id}-note-text`, "Text", note, 12, "400", "$color/muted-foreground")],
                  },
                ]
              : []),
            ...options,
          ],
        },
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
          id: `${id}-footer`,
          name: "Footer",
          width: "fill_container",
          padding: "$spacing/1",
          children: [
            {
              type: "ref",
              id: `${id}-members`,
              name: "View Room members",
              ref: "button-ghost",
              width: "fill_container",
              justifyContent: "start",
              descendants: {
                "button-ghost-label": { content: "View Room members" },
                "button-ghost-leading": { enabled: true, icon: "users", name: "Icon / Lucide / users" },
              },
            },
          ],
        },
      ],
    },
  );
};

const everyone = [
  ["agent", true, "Atlas", "AT"],
  ["agent", false, "Nova", "NO"],
  ["person", false, "Ana Souza", "AS"],
  ["person", false, "Bruno Lima", "BL"],
];

export const mentionLists = [
  mentionList("Default", null, everyone),
  mentionList("No agents", "No agents in this Room yet.", [
    ["person", true, "Ana Souza", "AS"],
    ["person", false, "Bruno Lima", "BL"],
  ]),
];

// #93 (copy of production, #17): the other states of the list, as mention-list.tsx shows them. Filtering is "@a"; Keyboard,
// the arrows moved down to the third row; No matching agents is "@b", which finds a person and no agent; No results,
// a query that finds no one.
export const mentionListStates = [
  mentionList("Filtering", null, [
    ["agent", true, "Atlas", "AT"],
    ["person", false, "Ana Souza", "AS"],
  ]),
  mentionList(
    "Keyboard",
    null,
    everyone.map(([kind, , name, initials], i) => [kind, i === 2, name, initials]),
  ),
  mentionList("No matching agents", "No matching agents.", [["person", true, "Bruno Lima", "BL"]]),
  mentionList("No results", "No matching agents.", []),
];

// A mention in a message: the name highlighted, with the Agent badge after an agent. In the composer, only the
// highlight behind the text being written.
export const mentions = ["Agent", "Person"].flatMap((kind) =>
  ["Message", "Composer"].map((place) => {
    const id = `mention-${kind}-${place}`.toLowerCase();
    const chip = {
      type: "frame",
      id: `${id}-chip`,
      name: "Highlight",
      layout: "horizontal",
      padding: [0, "$spacing/0.5"],
      cornerRadius: "$radius/sm",
      fill: "$color/accent",
      children: [
        text(
          `${id}-name`,
          "Name",
          kind === "Agent" ? "@Atlas" : "@Ana Souza",
          14,
          place === "Message" ? "500" : "400",
          place === "Message" ? "$color/accent-foreground" : "$color/foreground",
          { lineHeight: 1.5 },
        ),
      ],
    };
    return component(
      id,
      "Conversation",
      "Mention",
      { Kind: kind, Place: place },
      {
        layout: "horizontal",
        gap: "$spacing/1",
        alignItems: "center",
        children: [
          chip,
          ...(kind === "Agent" && place === "Message"
            ? [{ type: "ref", id: `${id}-badge`, name: "Agent badge", ref: "agent-badge-agent" }]
            : []),
        ],
      },
    );
  }),
);

// An agent put in the Room or taken out of it, as the other changes of the Room: the icon tells which.
export const agentLines = [
  ["Agent added", "bot", "Ana Souza added Atlas"],
  ["Agent removed", "bot-off", "Ana Souza removed Atlas"],
].map(([event, glyph, line]) => {
  const id = `system-line-${event.toLowerCase().replace(" ", "-")}`;
  return component(
    id,
    "Conversation",
    "System line",
    { Event: event },
    {
      width: 720,
      layout: "horizontal",
      gap: "$spacing/1.5",
      padding: ["$spacing/1", 0],
      alignItems: "center",
      justifyContent: "center",
      children: [
        icon(`${id}-icon`, glyph, 14, "$color/muted-foreground"),
        text(`${id}-text`, "Text", line, 12, "400", "$color/muted-foreground"),
      ],
    },
  );
});

// #92 (proposal, founder's acceptance pending): the day between two messages of different days, in the time zone of
// who reads. The centered muted label the approved screens of #111 already draw as "Today" (design/176-agent-working),
// as its own component; Day=Date reads as the weekday and the date, with the year only when it is not this year
// (design/92-day-separator/).
const dayLabel = { Today: "Today", Yesterday: "Yesterday", Date: "Wednesday, October 14" };

export const daySeparators = Object.entries(dayLabel).map(([day, label]) => {
  const id = `day-separator-${day.toLowerCase()}`;
  return component(
    id,
    "Conversation",
    "Day separator",
    { Day: day },
    {
      width: 720,
      layout: "horizontal",
      padding: ["$spacing/1", 0],
      justifyContent: "center",
      children: [text(`${id}-label`, "Label", label, 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 })],
    },
  );
});

// #242 (proposal, founder's acceptance pending): the citations of an agent's answer (design/242-room-collections/), as
// Dust does with Notion (#2, citation): a number inline with the icon of the source, the passage the agent read on
// hover or focus, a click that opens the origin, and the sources cited at the end of the message.

const sourceSlug = (source) => source.toLowerCase().replaceAll(" ", "-");
const SOURCES = ["Notion", "Google Drive", "File"];

// The mark of each source at the size of text. A placeholder drawn with the tokens, as Library / Provider mark: the
// code uses the provider's own logo (`Logo / Provider / <brand>`, docs/DESIGN.md); a File is any uploaded file.
const sourceIconLook = {
  Notion: { fill: "$color/foreground", letter: "N", color: "$color/background" },
  "Google Drive": { fill: "$color/accent", glyph: "triangle", color: "$color/accent-foreground" },
  File: { fill: "$color/background", glyph: "file-text", color: "$color/muted-foreground", stroke: "$color/border" },
};

const sourceIcons = SOURCES.map((source) => {
  const look = sourceIconLook[source];
  const id = `source-icon-${sourceSlug(source)}`;
  return component(
    id,
    "Conversation",
    "Source icon",
    { Source: source },
    {
      width: 16,
      height: 16,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/sm",
      fill: look.fill,
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        look.letter
          ? text(`${id}-glyph`, "Glyph", look.letter, 10, "700", look.color)
          : icon(`${id}-glyph`, look.glyph, 10, look.color),
      ],
    },
  );
});

const sourceIcon = (id, source, extra = {}) => ({
  type: "ref",
  id,
  name: "Source icon",
  ref: `source-icon-${sourceSlug(source)}`,
  ...extra,
});

// The number inline, after the passage it backs. Hover and Focus are the same look, Focus with the ring of the
// keyboard; both open Conversation / Citation card. Missing is a document deleted at the source after the answer:
// the number stays, so the answer still reads, muted.
const citationLook = {
  Default: { fill: "$color/background", stroke: "$color/border", number: "$color/foreground" },
  Hover: { fill: "$color/accent", stroke: "$color/accent", number: "$color/accent-foreground" },
  Focus: { fill: "$color/accent", stroke: "$color/ring", strokeWidth: 2, number: "$color/accent-foreground" },
  Missing: { stroke: "$color/border", number: "$color/muted-foreground", dim: true },
};

const citations = SOURCES.flatMap((source) =>
  Object.entries(citationLook).map(([state, look]) => {
    const id = `citation-${sourceSlug(source)}-${state.toLowerCase()}`;
    return component(
      id,
      "Conversation",
      "Citation",
      { Source: source, State: state },
      {
        height: 20,
        layout: "horizontal",
        gap: "$spacing/1",
        padding: [0, "$spacing/1"],
        alignItems: "center",
        cornerRadius: "$radius/sm",
        ...(look.fill && { fill: look.fill }),
        stroke: look.stroke,
        strokeWidth: look.strokeWidth ?? 1,
        children: [
          sourceIcon(`${id}-icon`, source, look.dim ? { opacity: 0.5 } : {}),
          text(`${id}-number`, "Number", "1", 11, "500", look.number),
        ],
      },
    );
  }),
);

// What each source shows in the card and in the list: where the document is, its title, the passage the agent read
// (kept in the citation, so it shows even when the document is gone) and how it opens. An uploaded file opens through
// a route of the API that checks the reader can read the Room (#2).
const sourceText = {
  Notion: {
    location: "Notion · Product wiki",
    title: "Roadmap",
    passage: "Onboarding drop-off at step 3 is 38%, above the 25% target we set for the launch.",
    open: "Open in Notion",
    deleted: "Deleted in Notion",
  },
  "Google Drive": {
    location: "Google Drive · Product specs",
    title: "Pricing review",
    passage: "The copy of the new pricing page is waiting for legal; approval is expected after Thursday.",
    open: "Open in Google Drive",
    deleted: "Deleted in Google Drive",
  },
  File: {
    location: "Files · Uploaded by Ana Souza",
    title: "Support plan.pdf",
    passage: "There is no runbook for the new plan yet. Support needs two days to rehearse it before launch.",
    open: "Open file",
    deleted: "Deleted from Files",
  },
};

const deletedBadge = (id, label) => ({
  type: "ref",
  id,
  name: "State",
  ref: "badge-destructive",
  descendants: {
    "badge-destructive-label": { content: label },
    "badge-destructive-icon": { enabled: true, icon: "circle-alert", name: "Icon / Lucide / circle-alert" },
  },
});

// The card over a citation, on hover or keyboard focus: the source and where the document is, its title, the passage
// and Open. Missing keeps the passage and says the document was deleted at the source, with nothing to open.
const citationCards = SOURCES.flatMap((source) =>
  ["Default", "Missing"].map((state) => {
    const id = `citation-card-${sourceSlug(source)}-${state.toLowerCase()}`;
    const look = sourceText[source];
    const missing = state === "Missing";
    return component(
      id,
      "Conversation",
      "Citation card",
      { Source: source, State: state },
      {
        width: 360,
        layout: "vertical",
        gap: "$spacing/3",
        padding: "$spacing/4",
        cornerRadius: "$radius/lg",
        fill: "$color/popover",
        stroke: "$color/border",
        strokeWidth: 1,
        // As Conversation / Working line, Placement=Pinned: index.css has no shadow token yet, so the colour is a literal.
        effect: { type: "shadow", shadowType: "outer", color: "#0000000f", offset: { x: 0, y: 2 }, blur: 8 },
        children: [
          {
            type: "frame",
            id: `${id}-head`,
            name: "Source",
            layout: "horizontal",
            gap: "$spacing/2",
            alignItems: "center",
            children: [
              sourceIcon(`${id}-icon`, source),
              text(`${id}-location`, "Location", look.location, 12, "400", "$color/muted-foreground", {
                lineHeight: LINE_12,
              }),
            ],
          },
          text(`${id}-title`, "Title", missing ? "Pricing 2025" : look.title, 14, "600", "$color/foreground", {
            textGrowth: "fixed-width",
            width: "fill_container",
            lineHeight: 1.5,
          }),
          {
            type: "frame",
            id: `${id}-quote`,
            name: "Quote",
            width: "fill_container",
            layout: "horizontal",
            gap: "$spacing/3",
            children: [
              {
                type: "frame",
                id: `${id}-bar`,
                name: "Bar",
                width: 2,
                height: "fill_container",
                cornerRadius: "$radius/full",
                fill: "$color/border",
              },
              text(
                `${id}-passage`,
                "Passage",
                missing
                  ? "Annual plans keep the 2025 price until renewal; monthly plans move in January."
                  : look.passage,
                13,
                "400",
                "$color/foreground",
                { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_13 },
              ),
            ],
          },
          missing
            ? {
                type: "frame",
                id: `${id}-foot`,
                name: "Foot",
                width: "fill_container",
                layout: "vertical",
                gap: "$spacing/2",
                children: [
                  deletedBadge(`${id}-badge`, look.deleted),
                  text(
                    `${id}-note`,
                    "Note",
                    "This is the passage the agent read before the document was deleted.",
                    12,
                    "400",
                    "$color/muted-foreground",
                    { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_12 },
                  ),
                ],
              }
            : {
                type: "frame",
                id: `${id}-open`,
                name: "Open",
                layout: "horizontal",
                gap: "$spacing/1",
                alignItems: "center",
                children: [
                  link(`${id}-open-label`, "Label", look.open),
                  icon(`${id}-open-icon`, "external-link", 14, "$color/primary"),
                ],
              },
        ],
      },
    );
  }),
);

// One source in "Sources", at the end of the answer: each source cited once, in the order of the numbers. A click
// opens the origin, as the citation does; Missing is muted, with the badge, and opens nothing.
const sourceItems = SOURCES.flatMap((source) =>
  ["Default", "Missing"].map((state) => {
    const id = `source-item-${sourceSlug(source)}-${state.toLowerCase()}`;
    const look = sourceText[source];
    const missing = state === "Missing";
    return component(
      id,
      "Conversation",
      "Source item",
      { Source: source, State: state },
      {
        width: 500,
        height: 28,
        layout: "horizontal",
        gap: "$spacing/2",
        padding: [0, "$spacing/1"],
        alignItems: "center",
        cornerRadius: "$radius/sm",
        children: [
          text(`${id}-number`, "Number", "1", 12, "500", "$color/muted-foreground", { lineHeight: LINE_12 }),
          sourceIcon(`${id}-icon`, source, missing ? { opacity: 0.5 } : {}),
          text(
            `${id}-title`,
            "Title",
            missing ? "Pricing 2025" : look.title,
            13,
            "500",
            missing ? "$color/muted-foreground" : "$color/foreground",
            { lineHeight: LINE_13 },
          ),
          text(`${id}-location`, "Location", look.location, 12, "400", "$color/muted-foreground", {
            textGrowth: "fixed-width",
            width: "fill_container",
            lineHeight: LINE_12,
          }),
          missing
            ? deletedBadge(`${id}-badge`, look.deleted)
            : icon(`${id}-open`, "external-link", 14, "$color/muted-foreground"),
        ],
      },
    );
  }),
);

// A Collection added to the Room or removed from it, as the other changes of the Room (#248: collection.added and
// collection.removed).
const collectionLines = [
  ["Collection added", "layers-plus", "Carla Dias added the Collection Sales playbook"],
  ["Collection removed", "circle-minus", "Carla Dias removed the Collection Onboarding"],
].map(([event, glyph, line]) => {
  const id = `system-line-${event.toLowerCase().replace(" ", "-")}`;
  return component(
    id,
    "Conversation",
    "System line",
    { Event: event },
    {
      width: 720,
      layout: "horizontal",
      gap: "$spacing/1.5",
      padding: ["$spacing/1", 0],
      alignItems: "center",
      justifyContent: "center",
      children: [
        icon(`${id}-icon`, glyph, 14, "$color/muted-foreground"),
        text(`${id}-text`, "Text", line, 12, "400", "$color/muted-foreground"),
      ],
    },
  );
});

// #299 (proposal, founder's acceptance pending): a member suspended when they lose access to a Collection of the
// Room, and back when they get it again (#3, P5: member.suspended and member.reinstated). Everyone left in the Room
// sees them; the suspended person sees nothing of the Room.
const accessLines = [
  ["Suspended", "user-x", "Bruno Lima lost access to Sales playbook and is suspended"],
  ["Reinstated", "user-check", "Bruno Lima is back"],
].map(([event, glyph, line]) => {
  const id = `system-line-${event.toLowerCase()}`;
  return component(
    id,
    "Conversation",
    "System line",
    { Event: event },
    {
      width: 720,
      layout: "horizontal",
      gap: "$spacing/1.5",
      padding: ["$spacing/1", 0],
      alignItems: "center",
      justifyContent: "center",
      children: [
        icon(`${id}-icon`, glyph, 14, "$color/muted-foreground"),
        text(`${id}-text`, "Text", line, 12, "400", "$color/muted-foreground"),
      ],
    },
  );
});

// #381 (proposal, founder's acceptance pending): the state of a run beside its @agent in the request (epic #4, P11 and
// P13), until the run ends. Discreet: 12 px, muted, on the background of the page inside the bubble. Each active member
// gets the gesture in the label (Viewer=Member): Stop on a run that works, waits for another or awaits approval, Remove
// from queue on one that hasn't started (P10); the Owner who reads the Room without being a member gets the state alone
// (Viewer=Reader). Waiting names the run it waits for; a screen writes the agent over "@Analista".
const runLook = {
  Queued: ["clock", "Queued", "Remove from queue"],
  Working: ["loader-circle", "Working", "Stop"],
  Waiting: ["hourglass", "Waiting for @Analista", "Stop"],
  "Awaiting approval": ["shield-alert", "Awaiting approval", "Stop"],
};

const runLabels = Object.entries(runLook).flatMap(([state, [glyph, label, gesture]]) =>
  ["Member", "Reader"].map((viewer) => {
    const id = `run-label-${state.toLowerCase().replace(" ", "-")}-${viewer.toLowerCase()}`;
    return component(
      id,
      "Conversation",
      "Run label",
      { State: state, Viewer: viewer },
      {
        height: 22,
        layout: "horizontal",
        gap: "$spacing/1",
        padding: [0, "$spacing/2"],
        alignItems: "center",
        cornerRadius: "$radius/full",
        fill: "$color/background",
        stroke: "$color/border",
        strokeWidth: 1,
        children: [
          icon(`${id}-icon`, glyph, 12, "$color/muted-foreground"),
          text(`${id}-label`, "Label", label, 12, "500", "$color/muted-foreground", { lineHeight: LINE_12 }),
          ...(viewer === "Member"
            ? [
                text(`${id}-separator`, "Separator", "·", 12, "400", "$color/muted-foreground", {
                  lineHeight: LINE_12,
                }),
                text(`${id}-gesture`, "Gesture", gesture, 12, "500", "$color/primary", { lineHeight: LINE_12 }),
              ]
            : []),
        ],
      },
    );
  }),
);

// #381 (proposal, founder's acceptance pending): who stopped a run and, below, what it had already done in other tools
// (epic #4, P10: the actions executed, or "Nothing had been done in other tools."). Never anything of the answer, not
// even the part written before the stop. A request taken out of the queue gets a line of its own.
const stopLines = [
  ["Stopped", "octagon-pause", "Ana Souza stopped Atlas.", "Created an issue in Linear"],
  ["Removed from queue", "list-x", "Ana Souza removed the request to Atlas from the queue."],
].map(([event, glyph, line, done]) => {
  const id = `system-line-${event.toLowerCase().replaceAll(" ", "-")}`;
  const row = {
    type: "frame",
    id: `${id}-row`,
    name: "Row",
    layout: "horizontal",
    gap: "$spacing/1.5",
    alignItems: "center",
    children: [
      icon(`${id}-icon`, glyph, 14, "$color/muted-foreground"),
      text(`${id}-text`, "Text", line, 12, "400", "$color/muted-foreground"),
    ],
  };
  return component(
    id,
    "Conversation",
    "System line",
    { Event: event },
    {
      width: 720,
      layout: "vertical",
      gap: "$spacing/0.5",
      padding: ["$spacing/1", 0],
      alignItems: "center",
      children: [
        row,
        ...(done === undefined
          ? []
          : [text(`${id}-done`, "Done", done, 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 })]),
      ],
    },
  );
});

// #380 (proposal, founder's acceptance pending): the approval request in the conversation (epic #4, P3, P9, P10 and
// P13), where approval.requested entered the log, aligned with the bubbles. Every active member sees all of it: the
// agent, who asked for the run, the Tool, the operation, the account it acts as, each argument whole and exactly as it
// will run, and the deadline. Approve and Decline are for members only (Viewer=Member); the Owner who reads the Room
// without being a member sees the same card without them (Viewer=Reader). After the decision the card stays, saying
// who decided and what happened to the action; Too late is the approval refused because it came after the request
// expired (approval_expired).

// One argument: its name and its value whole. Cut is a long value folded to five lines with "Show all"; the value
// stays whole in the card, only hidden (Expanded shows it, with "Show less").
const LONG_VALUE =
  "Drop-off at step 3 of onboarding is 38%, above the 25% target set for the launch. Found in launch-plan on Oct 25.";

const approvalArguments = ["Default", "Cut", "Expanded"].map((state) => {
  const id = `approval-argument-${state.toLowerCase()}`;
  const value = text(
    `${id}-value`,
    "Value",
    state === "Default" ? "Product" : LONG_VALUE,
    13,
    "400",
    "$color/foreground",
    {
      textGrowth: "fixed-width",
      width: "fill_container",
      lineHeight: LINE_13,
    },
  );
  return component(
    id,
    "Conversation",
    "Approval argument",
    { State: state },
    {
      width: 476,
      layout: "horizontal",
      gap: "$spacing/3",
      children: [
        text(`${id}-name`, "Name", state === "Default" ? "team" : "description", 12, "500", "$color/muted-foreground", {
          textGrowth: "fixed-width",
          width: 88,
          lineHeight: LINE_13 * (13 / 12),
        }),
        {
          type: "frame",
          id: `${id}-body`,
          name: "Body",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            state === "Cut"
              ? {
                  type: "frame",
                  id: `${id}-fold`,
                  name: "Fold",
                  width: "fill_container",
                  height: 100,
                  layout: "vertical",
                  clip: true,
                  children: [value],
                }
              : value,
            ...(state === "Default"
              ? []
              : [
                  link(
                    `${id}-toggle`,
                    state === "Cut" ? "Show all" : "Show less",
                    state === "Cut" ? "Show all" : "Show less",
                  ),
                ]),
          ],
        },
      ],
    },
  );
});

// #381 (proposal, founder's acceptance pending): the request above an answer, with how many messages came after it
// when the conversation moved on (epic #4, P11). The answer stays at the end of the log (ADR-0010); a click goes to the
// request.
const replyQuoteNewer = component(
  "reply-quote-newer",
  "Conversation",
  "Reply quote",
  { State: "Newer messages" },
  {
    layout: "horizontal",
    gap: "$spacing/2",
    padding: ["$spacing/1", "$spacing/2"],
    alignItems: "center",
    cornerRadius: "$radius/sm",
    fill: "$color/muted",
    children: [
      icon("reply-quote-newer-icon", "reply", 14, "$color/muted-foreground"),
      text("reply-quote-newer-author", "Author", "Ana Souza", 12, "500", "$color/foreground", { lineHeight: LINE_12 }),
      text("reply-quote-newer-excerpt", "Excerpt", "summarize the launch risks", 12, "400", "$color/muted-foreground", {
        lineHeight: LINE_12,
      }),
      text("reply-quote-newer-count", "Newer", "· 4 newer messages", 12, "400", "$color/muted-foreground", {
        lineHeight: LINE_12,
      }),
    ],
  },
);

const AT = "Approved by Bruno Lima at 14:05";
const DEADLINE = "Expires in 24 h · Oct 26 at 14:02";
const EXPIRED = "Expired on Oct 26 at 14:02 · no one decided in 24 h";
// [state, badge variant, badge label, status icon, status, status icon colour]
const approvalLook = [
  ["Pending", "Accent", "Awaiting approval", "clock", DEADLINE],
  ["Approved", "Secondary", "Approved", "check", `${AT} · waiting to run`],
  ["Running", "Outline", "Running", "loader-circle", `${AT} · running in Linear…`],
  ["Done", "Secondary", "Done", "circle-check", `${AT} · done in Linear at 14:05`],
  ["Failed", "Destructive", "Failed", "circle-alert", `${AT} · Linear returned an error, so nothing was done`, true],
  [
    "Interrupted",
    "Destructive",
    "Interrupted",
    "triangle-alert",
    `${AT} · interrupted, so it may or may not have happened in Linear`,
    true,
  ],
  ["Not allowed", "Outline", "Not allowed", "ban", `${AT} · No longer allowed in this Room, so it didn't run`],
  ["Declined", "Outline", "Declined", "x", "Declined by Bruno Lima at 14:05"],
  ["Expired", "Outline", "Expired", "timer-off", EXPIRED],
  ["Not needed", "Outline", "Not needed", "octagon-pause", "Not needed: Ana Souza stopped Atlas."],
  ["Too late", "Outline", "Expired", "timer-off", EXPIRED],
];

// The arguments of Linear's create_issue in the demonstration of epic #4; a screen replaces the list with its own.
const SAMPLE_ARGUMENTS = [
  ["team", "Product"],
  ["title", "Onboarding drop-off at step 3 is above target"],
  ["priority", "2"],
  ["labels", '["launch", "onboarding"]'],
  ["description", LONG_VALUE],
];

const approvalCard = ([state, badge, label, glyph, status, alarm], viewer) => {
  const id = `approval-card-${state.toLowerCase().replace(" ", "-")}-${viewer.toLowerCase()}`;
  const b = `badge-${badge.toLowerCase()}`;
  const pending = state === "Pending";
  const small = (sid, name, content, fill = "$color/muted-foreground", extra = {}) =>
    text(sid, name, content, 12, "400", fill, { lineHeight: LINE_12, ...extra });
  // A status or a note can be longer than a line: it wraps beside its icon.
  const wraps = { textGrowth: "fixed-width", width: "fill_container" };
  return component(
    id,
    "Conversation",
    "Approval card",
    { State: state, Viewer: viewer },
    {
      width: 540,
      layout: "vertical",
      gap: "$spacing/3",
      padding: "$spacing/4",
      cornerRadius: "$radius/lg",
      fill: "$color/background",
      stroke: pending ? "$color/primary" : "$color/border",
      strokeWidth: 1,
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
            { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-agent" },
            {
              type: "frame",
              id: `${id}-who`,
              name: "Who",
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
                    text(`${id}-agent`, "Agent", "Atlas", 13, "500", "$color/foreground", { lineHeight: LINE_13 }),
                    { type: "ref", id: `${id}-agent-badge`, name: "Agent badge", ref: "badge-agent" },
                    text(`${id}-asks`, "Asks", "asks to use a tool", 13, "400", "$color/muted-foreground", {
                      lineHeight: LINE_13,
                    }),
                  ],
                },
                small(`${id}-requester`, "Requester", "Asked by Ana Souza at 14:02"),
              ],
            },
            {
              type: "ref",
              id: `${id}-state`,
              name: "State",
              ref: b,
              descendants: { [`${b}-label`]: { content: label } },
            },
          ],
        },
        {
          type: "frame",
          id: `${id}-operation`,
          name: "Operation",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/1.5",
          alignItems: "center",
          children: [
            icon(`${id}-tool-icon`, "wrench", 14, "$color/muted-foreground"),
            text(`${id}-tool`, "Tool", "Linear", 13, "500", "$color/foreground", { lineHeight: LINE_13 }),
            text(`${id}-dot`, "Separator", "·", 13, "400", "$color/muted-foreground", { lineHeight: LINE_13 }),
            text(`${id}-name`, "Operation", "create_issue", 13, "500", "$color/foreground", { lineHeight: LINE_13 }),
            small(`${id}-account`, "Account", "as agora-bot@acme.com"),
          ],
        },
        {
          type: "frame",
          id: `${id}-arguments`,
          name: "Arguments",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/2",
          padding: "$spacing/3",
          cornerRadius: "$radius/md",
          fill: "$color/muted",
          children: [
            {
              type: "frame",
              id: `${id}-argument-list`,
              name: "Argument list",
              width: "fill_container",
              layout: "vertical",
              gap: "$spacing/2",
              children: SAMPLE_ARGUMENTS.map(([name, value], i) => ({
                type: "ref",
                id: `${id}-argument-${i + 1}`,
                name: "Argument",
                ref: "approval-argument-default",
                width: "fill_container",
                descendants: {
                  "approval-argument-default-name": { content: name },
                  "approval-argument-default-value": { content: value },
                },
              })),
            },
          ],
        },
        ...(pending ? [small(`${id}-exactly`, "Exactly", "Approving runs this once, exactly as shown.")] : []),
        {
          type: "frame",
          id: `${id}-status`,
          name: "Status",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/1.5",
          alignItems: "start",
          children: [
            icon(`${id}-status-icon`, glyph, 14, alarm ? "$color/destructive" : "$color/muted-foreground"),
            small(`${id}-status-text`, "Text", status, alarm ? "$color/destructive" : "$color/muted-foreground", wraps),
          ],
        },
        ...(state === "Too late"
          ? [
              {
                type: "frame",
                id: `${id}-late`,
                name: "Late",
                width: "fill_container",
                layout: "horizontal",
                gap: "$spacing/1.5",
                alignItems: "center",
                children: [
                  icon(`${id}-late-icon`, "circle-alert", 14, "$color/destructive"),
                  small(
                    `${id}-late-text`,
                    "Text",
                    "Your approval arrived after the request expired, so it wasn't used. Nothing was done.",
                    "$color/destructive",
                    wraps,
                  ),
                ],
              },
            ]
          : []),
        ...(pending && viewer === "Member"
          ? [
              {
                type: "frame",
                id: `${id}-actions`,
                name: "Actions",
                width: "fill_container",
                layout: "horizontal",
                gap: "$spacing/2",
                justifyContent: "end",
                children: [
                  {
                    type: "ref",
                    id: `${id}-decline`,
                    name: "Decline",
                    ref: "button-outline",
                    descendants: { "button-outline-label": { content: "Decline" } },
                  },
                  {
                    type: "ref",
                    id: `${id}-approve`,
                    name: "Approve",
                    ref: "button-default",
                    descendants: { "button-default-label": { content: "Approve" } },
                  },
                ],
              },
            ]
          : []),
        ...(pending && viewer === "Reader"
          ? [small(`${id}-reader`, "Reader", "Members of the Room approve or decline. Join to decide.")]
          : []),
      ],
    },
  );
};

const approvalCards = [
  ...approvalLook.map((look) => approvalCard(look, "Member")),
  approvalCard(approvalLook[0], "Reader"),
];

// #242, #299, #380 and #381: the rows of Conversation; the areas after it in build-lib.mjs move down, and nothing
// above them moves.
export const rows = [
  [...sourceIcons, ...collectionLines],
  citations.slice(0, 6),
  citations.slice(6),
  citationCards.slice(0, 3),
  citationCards.slice(3),
  sourceItems.slice(0, 3),
  sourceItems.slice(3),
  accessLines,
  // #380: the cards are taller than a row, so each row of them is followed by an empty one.
  approvalArguments,
  approvalCards.slice(0, 4),
  [],
  approvalCards.slice(4, 8),
  [],
  approvalCards.slice(8),
  [],
  // #381
  runLabels,
  [...stopLines, replyQuoteNewer],
];

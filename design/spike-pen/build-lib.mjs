// Spike #130: writes agora.lib.pen straight as JSON, without the pen.dev app.
// ADR-0028: the values of the tokens are written here, named as in docs/DESIGN.md ("Variáveis"); apps/web/src/index.css
// copies them, and `bun run check:tokens` reports any difference.
// Variants live in `metadata`, as the Zoppy design system does: pen.dev has no native variant sets.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const colors = {
  background: "#ffffff",
  foreground: "#252b28",
  card: "#ffffff",
  "card-foreground": "#252b28",
  popover: "#ffffff",
  "popover-foreground": "#252b28",
  primary: "#245cff",
  "primary-foreground": "#ffffff",
  secondary: "#dcdad2",
  "secondary-foreground": "#252b28",
  muted: "#f7f7f4",
  "muted-foreground": "#5f6861",
  accent: "#edf2ff",
  "accent-foreground": "#245cff",
  border: "#dedfd8",
  input: "#dedfd8",
  ring: "#245cff",
  destructive: "#b42318",
  sidebar: "#202522",
  "sidebar-foreground": "#f3eee4",
  "sidebar-primary": "#245cff",
  "sidebar-primary-foreground": "#ffffff",
  "sidebar-accent": "#2d3430",
  "sidebar-accent-foreground": "#f3eee4",
  "sidebar-border": "#424b45",
  "sidebar-ring": "#8ca9ff",
  "message-own": "#dcdad2",
  "agent-tint": "#edf2ff",
  "action-hover": "#1d4bd1",
};

const variables = {};
for (const [name, value] of Object.entries(colors)) variables[`color/${name}`] = { type: "color", value };

// --radius in px (0.75rem) and the shadcn multipliers of the @theme block of index.css.
const radius = 12;
const radii = { sm: 0.6, md: 0.8, lg: 1, xl: 1.4, "2xl": 1.8 };
for (const [size, factor] of Object.entries(radii)) {
  variables[`radius/${size}`] = { type: "number", value: Math.round(radius * factor * 10) / 10 };
}
variables["radius/full"] = { type: "number", value: 9999 };
variables["radius/composer"] = { type: "number", value: 18 };

// Tailwind spacing scale: step 1 = 4px (docs/DESIGN.md).
for (const step of [0.5, 1, 1.5, 2, 3, 4, 4.5, 5, 6, 7, 8, 10, 12, 16]) {
  variables[`spacing/${step}`] = { type: "number", value: step * 4 };
}
variables["font/sans"] = { type: "string", value: "DM Sans" };
// #170: the Branding file sets the wordmark and the brand titles in Instrument Serif (Figma 17:42).
variables["font/serif"] = { type: "string", value: "Instrument Serif" };

const text = (id, name, content, fontSize, fontWeight, fill, extra = {}) => ({
  type: "text",
  id,
  name,
  content,
  fontFamily: "$font/sans",
  fontSize,
  fontWeight,
  fill,
  ...extra,
});

const component = (id, area, title, variant, body) => ({
  type: "frame",
  id,
  name: `${area} / ${title} / ${Object.entries(variant)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
  reusable: true,
  metadata: { type: "agora", component: `${area} / ${title}`, variant },
  ...body,
});

const icon = (id, name, size, fill, extra = {}) => ({
  type: "icon",
  id,
  name: `Icon / Lucide / ${name}`,
  library: "lucide",
  icon: name,
  width: size,
  height: size,
  fill,
  ...extra,
});

// Every Size=Default button carries a leading icon, off by default: a screen turns it on and picks the glyph.
// State=Loading turns it on as the spinner, as the dialogs do while submitting (docs/DESIGN.md, "Enviando").
const buttonLook = {
  Default: { fill: "$color/primary", label: "$color/primary-foreground" },
  Outline: { fill: "$color/background", stroke: "$color/border", label: "$color/foreground" },
  Ghost: { label: "$color/primary" },
  Destructive: { fill: "$color/destructive", label: "$color/primary-foreground" },
};
const button = (kind, state) => {
  const look = buttonLook[kind];
  const id = `button-${kind.toLowerCase()}${state === "Loading" ? "-loading" : ""}`;
  return component(
    id,
    "Controls",
    "Button",
    { Variant: kind, Size: "Default", State: state },
    {
      height: 40,
      layout: "horizontal",
      padding: [0, "$spacing/4"],
      gap: "$spacing/2",
      alignItems: "center",
      justifyContent: "center",
      cornerRadius: "$radius/sm",
      ...(look.fill && { fill: look.fill }),
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      ...(state === "Loading" && { opacity: 0.8 }),
      children: [
        state === "Loading"
          ? icon(`${id}-leading`, "loader-circle", 16, look.label)
          : icon(`${id}-leading`, "plus", 16, look.label, { enabled: false }),
        text(`${id}-label`, "Label", "Button", 13, "500", look.label),
      ],
    },
  );
};
const iconButton = (kind, glyph, size, fill, color) =>
  component(
    kind === "Default" ? "button-icon" : `button-${kind.toLowerCase()}-icon`,
    "Controls",
    "Button",
    { Variant: kind, Size: "Icon", State: "Default" },
    {
      width: size,
      height: size,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(fill && { fill }),
      children: [
        icon(kind === "Default" ? "button-icon-glyph" : `button-${kind.toLowerCase()}-icon-glyph`, glyph, 20, color),
      ],
    },
  );
const buttons = [
  ...Object.keys(buttonLook).map((kind) => button(kind, "Default")),
  button("Default", "Loading"),
  button("Destructive", "Loading"),
  iconButton("Default", "arrow-up", 36, "$color/primary", "$color/primary-foreground"),
  iconButton("Ghost", "ellipsis", 32, undefined, "$color/muted-foreground"),
];

const avatar = (id) => ({
  type: "frame",
  id,
  name: "Avatar",
  width: 32,
  height: 32,
  layout: "horizontal",
  cornerRadius: "$radius/full",
  fill: "$color/secondary",
  justifyContent: "center",
  alignItems: "center",
  children: [text(`${id}-initials`, "Initials", "AN", 12, "500", "$color/foreground")],
});

const statusText = { Sending: "Sending…", "Not sent": "Not sent · Try again" };
// #176: Actor follows the Figma set approved in #111 (Actor=Self|Person|Agent); Side stays for the existing screens.
const bubbles = [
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

const composers = ["Empty", "Refused"].map((state) => {
  const id = `composer-${state.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Composer",
    { State: state },
    {
      width: 720,
      height: 112,
      layout: "vertical",
      gap: "$spacing/4",
      padding: "$spacing/4",
      cornerRadius: "$radius/composer",
      fill: "$color/background",
      stroke: "$color/border",
      strokeWidth: 1,
      children: [
        text(`${id}-placeholder`, "Placeholder", "Message #general…", 14, "400", "$color/muted-foreground"),
        {
          type: "frame",
          id: `${id}-actions`,
          name: "Actions",
          width: "fill_container",
          height: 36,
          layout: "horizontal",
          gap: "$spacing/3",
          alignItems: "center",
          justifyContent: "end",
          children: [
            ...(state === "Refused"
              ? [
                  text(`${id}-refusal`, "Refusal", "This message is too long.", 12, "400", "$color/destructive", {
                    textGrowth: "fixed-width",
                    width: "fill_container",
                  }),
                ]
              : []),
            { type: "ref", id: `${id}-send`, name: "Send", ref: "button-icon" },
          ],
        },
      ],
    },
  );
});

// #123: People and invites, menus, the invite chips and the dialog. Named by what they are, not by the screen
// that first used them, so the whole app reuses them (founder's decision on #123).
const badgeLook = {
  Secondary: { fill: "$color/secondary", label: "$color/foreground" },
  Outline: { stroke: "$color/border", label: "$color/muted-foreground" },
  Accent: { fill: "$color/accent", label: "$color/accent-foreground" },
  Destructive: { stroke: "$color/destructive", label: "$color/destructive" },
};
const badges = Object.entries(badgeLook).map(([kind, look]) => {
  const id = `badge-${kind.toLowerCase()}`;
  return component(
    id,
    "Controls",
    "Badge",
    { Variant: kind },
    {
      layout: "horizontal",
      padding: ["$spacing/0.5", "$spacing/2"],
      gap: "$spacing/1",
      alignItems: "center",
      cornerRadius: "$radius/full",
      ...(look.fill && { fill: look.fill }),
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        icon(`${id}-icon`, "bot", 12, look.label, { enabled: false }),
        text(`${id}-label`, "Label", "Badge", 12, "500", look.label),
      ],
    },
  );
});

// #138: Presence=Online puts a dot on the face of a person who has the Room open. There is no green token in the
// CSS, so the dot is the primary color, ringed with the background so it reads on any surface.
const onlineAvatar = component(
  "avatar-person-online",
  "People",
  "Avatar",
  { Kind: "Person", Presence: "Online" },
  {
    width: 32,
    height: 32,
    layout: "none",
    children: [
      {
        type: "frame",
        id: "avatar-person-online-face",
        name: "Face",
        x: 0,
        y: 0,
        width: 32,
        height: 32,
        layout: "horizontal",
        justifyContent: "center",
        alignItems: "center",
        cornerRadius: "$radius/full",
        fill: "$color/secondary",
        children: [text("avatar-person-online-initials", "Initials", "AN", 12, "500", "$color/foreground")],
      },
      {
        type: "frame",
        id: "avatar-person-online-dot",
        name: "Presence",
        x: 22,
        y: 22,
        width: 10,
        height: 10,
        cornerRadius: "$radius/full",
        fill: "$color/primary",
        stroke: "$color/background",
        strokeWidth: 2,
      },
    ],
  },
);
const avatars = ["Person", "Invite"].map((kind) => {
  const id = `avatar-${kind.toLowerCase()}`;
  return component(
    id,
    "People",
    "Avatar",
    { Kind: kind, Presence: "None" },
    {
      width: 32,
      height: 32,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/full",
      ...(kind === "Person"
        ? {
            fill: "$color/secondary",
            children: [text(`${id}-initials`, "Initials", "AN", 12, "500", "$color/foreground")],
          }
        : {
            fill: "$color/muted",
            stroke: "$color/border",
            strokeWidth: 1,
            children: [icon(`${id}-glyph`, "mail", 16, "$color/muted-foreground")],
          }),
    },
  );
});

// The two lists in Manage → Members share the columns: who, role, a third column and the row menu.
const cell = (id, name, width, children) => ({
  type: "frame",
  id,
  name,
  width,
  layout: "horizontal",
  gap: "$spacing/2",
  alignItems: "center",
  children,
});
const listRow = (kind, state) => {
  const id = `${kind.toLowerCase()}-row-${state.toLowerCase()}`;
  const person = kind === "Person";
  return component(
    id,
    "People",
    `${kind} row`,
    { State: state },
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
          { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: person ? "avatar-person" : "avatar-invite" },
          {
            type: "frame",
            id: `${id}-texts`,
            name: "Texts",
            layout: "vertical",
            gap: "$spacing/0.5",
            children: [
              text(`${id}-name`, "Name", person ? "Ana Souza" : "joao@acme.com", 14, "500", "$color/foreground"),
              text(
                `${id}-detail`,
                "Detail",
                person ? "ana@acme.com" : "Invited by Ana Souza · 2 days ago",
                13,
                "400",
                "$color/muted-foreground",
              ),
            ],
          },
        ]),
        cell(`${id}-role`, "Role", 120, [text(`${id}-role-text`, "Role", "Member", 14, "400", "$color/foreground")]),
        cell(`${id}-status`, person ? "Agents" : "Status", 200, [
          {
            type: "ref",
            id: `${id}-badge`,
            name: "Badge",
            ref: person ? "badge-accent" : "badge-secondary",
            descendants: {
              [person ? "badge-accent-icon" : "badge-secondary-icon"]: { enabled: person },
              [person ? "badge-accent-label" : "badge-secondary-label"]: {
                content: person ? "Can create agents" : "Expires in 5 days",
              },
            },
          },
        ]),
        {
          type: "ref",
          id: `${id}-menu`,
          name: "Row menu",
          ref: "button-ghost-icon",
          ...(state === "Active" && { fill: "$color/secondary" }),
        },
      ],
    },
  );
};
const rowsOfPeople = ["Person", "Invite"].flatMap((kind) => ["Default", "Active"].map((s) => listRow(kind, s)));

const menuItems = [
  ["Default", "Default"],
  ["Default", "Disabled"],
  ["Destructive", "Default"],
  ["Destructive", "Disabled"],
].map(([kind, state]) => {
  const id = `menu-item-${kind}-${state}`.toLowerCase();
  const color =
    state === "Disabled"
      ? "$color/muted-foreground"
      : kind === "Destructive"
        ? "$color/destructive"
        : "$color/foreground";
  return component(
    id,
    "Overlay",
    "Menu item",
    { Variant: kind, State: state },
    {
      width: 280,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: ["$spacing/2", "$spacing/2"],
      cornerRadius: "$radius/sm",
      children: [
        icon(`${id}-icon`, kind === "Destructive" ? "user-minus" : "shield", 16, color),
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-label`, "Label", "Menu item", 13, "500", color),
            // A disabled item says why, in the menu itself: nothing is hidden behind a tooltip.
            ...(state === "Disabled"
              ? [
                  text(`${id}-hint`, "Hint", "Why it is unavailable.", 12, "400", "$color/muted-foreground", {
                    textGrowth: "fixed-width",
                    width: "fill_container",
                  }),
                ]
              : []),
          ],
        },
      ],
    },
  );
});

const chipLook = {
  Default: { fill: "$color/muted", stroke: "$color/border", label: "$color/foreground" },
  Error: {
    fill: "$color/background",
    stroke: "$color/destructive",
    label: "$color/destructive",
    glyph: "circle-alert",
  },
  Resend: { fill: "$color/accent", label: "$color/accent-foreground", glyph: "refresh-cw" },
};
const chips = Object.entries(chipLook).map(([state, look]) => {
  const id = `email-chip-${state.toLowerCase()}`;
  return component(
    id,
    "Controls",
    "Email chip",
    { State: state },
    {
      height: 28,
      layout: "horizontal",
      padding: [0, "$spacing/2"],
      gap: "$spacing/1.5",
      alignItems: "center",
      cornerRadius: "$radius/sm",
      fill: look.fill,
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        icon(`${id}-icon`, look.glyph ?? "mail", 14, look.label, { enabled: look.glyph !== undefined }),
        text(`${id}-label`, "Email", "name@acme.com", 13, "400", look.label),
        icon(`${id}-remove`, "x", 14, look.label),
      ],
    },
  );
});

const fieldStroke = { Default: "$color/input", Focused: "$color/ring", Error: "$color/destructive" };
const fields = Object.entries(fieldStroke).map(([state, stroke]) => {
  const id = `form-field-${state.toLowerCase()}`;
  return component(
    id,
    "Controls",
    "Form field",
    { State: state },
    {
      width: 320,
      layout: "vertical",
      gap: "$spacing/1.5",
      children: [
        text(`${id}-label`, "Label", "Label", 13, "500", "$color/foreground"),
        {
          type: "frame",
          id: `${id}-input`,
          name: "Input",
          width: "fill_container",
          height: 40,
          layout: "horizontal",
          padding: [0, "$spacing/3"],
          gap: "$spacing/2",
          alignItems: "center",
          cornerRadius: "$radius/md",
          fill: "$color/background",
          stroke,
          strokeWidth: state === "Focused" ? 2 : 1,
          children: [
            text(`${id}-value`, "Value", "name@company.com", 14, "400", "$color/muted-foreground", {
              textGrowth: "fixed-width",
              width: "fill_container",
            }),
          ],
        },
        text(
          `${id}-message`,
          "Message",
          state === "Error" ? "Enter a valid email." : "Helper text.",
          12,
          "400",
          state === "Error" ? "$color/destructive" : "$color/muted-foreground",
          { textGrowth: "fixed-width", width: "fill_container" },
        ),
      ],
    },
  );
});

const noticeLook = {
  Info: { fill: "$color/accent", glyph: "info", color: "$color/accent-foreground", label: "$color/foreground" },
  Error: {
    stroke: "$color/destructive",
    glyph: "circle-alert",
    color: "$color/destructive",
    label: "$color/destructive",
  },
};
const notices = Object.entries(noticeLook).map(([kind, look]) => {
  const id = `notice-${kind.toLowerCase()}`;
  return component(
    id,
    "Feedback",
    "Notice",
    { Variant: kind },
    {
      width: 384,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: "$spacing/3",
      cornerRadius: "$radius/md",
      ...(look.fill && { fill: look.fill }),
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        icon(`${id}-icon`, look.glyph, 16, look.color),
        text(`${id}-text`, "Text", "Notice text.", 13, "400", look.label, {
          textGrowth: "fixed-width",
          width: "fill_container",
          lineHeight: 1.5,
        }),
      ],
    },
  );
});

// #138: the Members panel of a Room, beside the conversation (docs/DESIGN.md: a panel, not an overlay).
const panelHeader = component(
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

// One person of the Room: the role is the secondary line, and the menu holds what the viewer may do to them.
// A row without actions turns the menu off; State=Active is the row whose menu is open.
const memberRows = ["Default", "Active"].map((state) => {
  const id = `member-row-${state.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Member row",
    { State: state },
    {
      width: 312,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: ["$spacing/2", "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(state === "Active" && { fill: "$color/muted" }),
      children: [
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-person" },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "Ana Souza", 14, "500", "$color/foreground"),
            text(`${id}-role`, "Role", "Member", 12, "400", "$color/muted-foreground"),
          ],
        },
        {
          type: "ref",
          id: `${id}-menu`,
          name: "Row menu",
          ref: "button-ghost-icon",
          ...(state === "Active" && { fill: "$color/secondary" }),
        },
      ],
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
const systemLines = Object.entries(systemGlyph).map(([event, [glyph, line]]) => {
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
const typingLines = Object.entries(typingWords).map(([count, words]) => {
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

// Overlay / Dialog as in Figma (380:23027) and docs/DESIGN.md: the body is a slot the screen replaces; an Alert has none.
const dialogs = [
  ["Form", "Small"],
  ["Form", "Medium"],
  ["Alert", "Small"],
].flatMap(([kind, size]) =>
  ["Default", "Submitting", "Submit error"].map((state) => {
    const id = `dialog-${kind}-${size}-${state}`.toLowerCase().replace(" ", "-");
    const primary =
      (kind === "Alert" ? "button-destructive" : "button-default") + (state === "Submitting" ? "-loading" : "");
    return component(
      id,
      "Overlay",
      "Dialog",
      { Kind: kind, Size: size, State: state },
      {
        width: size === "Small" ? 440 : 560,
        layout: "vertical",
        gap: "$spacing/5",
        padding: "$spacing/6",
        cornerRadius: "$radius/xl",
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
            gap: "$spacing/4",
            children: [
              {
                type: "frame",
                id: `${id}-texts`,
                name: "Texts",
                width: "fill_container",
                layout: "vertical",
                gap: "$spacing/1.5",
                children: [
                  text(`${id}-title`, "Title", "Dialog title", 18, "600", "$color/foreground"),
                  text(`${id}-description`, "Description", "Description.", 14, "400", "$color/muted-foreground", {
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
            id: `${id}-body`,
            name: "Body",
            width: "fill_container",
            layout: "vertical",
            gap: "$spacing/4",
            slot: [],
            enabled: kind === "Form",
            children: [text(`${id}-body-text`, "Content", "Body", 14, "400", "$color/muted-foreground")],
          },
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
              // The note says what is happening or what failed, on its own line so a long reason still reads well.
              ...(state === "Default"
                ? []
                : [
                    text(
                      `${id}-note`,
                      "Note",
                      state === "Submit error" ? "Something went wrong. Try again." : "Working…",
                      13,
                      "400",
                      state === "Submit error" ? "$color/destructive" : "$color/muted-foreground",
                      { textGrowth: "fixed-width", width: "fill_container", lineHeight: 1.5 },
                    ),
                  ]),
              {
                type: "frame",
                id: `${id}-actions`,
                name: "Actions",
                width: "fill_container",
                layout: "horizontal",
                gap: "$spacing/2",
                alignItems: "center",
                justifyContent: "end",
                children: [
                  {
                    type: "ref",
                    id: `${id}-cancel`,
                    name: "Cancel",
                    ref: "button-outline",
                    ...(state === "Submitting" && { opacity: 0.5 }),
                    descendants: { "button-outline-label": { content: "Cancel" } },
                  },
                  { type: "ref", id: `${id}-primary`, name: "Primary", ref: primary },
                ],
              },
            ],
          },
        ],
      },
    );
  }),
);

// #121: the band under the header while the realtime connection is down (apps/web/src/lib/realtime.ts). The text is
// fixed per state, since the code picks the state. No warning token exists in the CSS, so Still reconnecting stands out
// with secondary, not amber. Layout=Inline is one row, 44 high in every state from 720 px of band width, where every
// detail fits on one line, so the page does not jump when the state changes; below 720 px the code switches to
// Layout=Stacked, title over detail and Try now under them. In both the detail wraps instead of running under
// Try now, and the band grows taller.
const bannerLook = {
  Connecting: {
    fill: "$color/muted",
    title: "Connecting…",
    detail: "Messages you send will go out once Agora is connected.",
  },
  Reconnecting: {
    fill: "$color/muted",
    title: "Reconnecting…",
    detail: "Messages you send will go out when the connection is back.",
  },
  "Still reconnecting": {
    fill: "$color/secondary",
    glyph: "circle-alert",
    title: "Still reconnecting…",
    detail: "New messages may be delayed. Yours are saved and will be sent.",
  },
  Offline: {
    fill: "$color/muted",
    glyph: "wifi-off",
    title: "You're offline.",
    detail: "Check your internet connection. Messages will be sent when you're back online.",
  },
};
const connectionBanners = ["Inline", "Stacked"].flatMap((layout) =>
  Object.entries(bannerLook).map(([state, look]) => {
    const id = `connection-banner-${state.toLowerCase().replace(" ", "-")}-${layout.toLowerCase()}`;
    const stacked = layout === "Stacked";
    const line = (part, name, fontWeight, fill) =>
      text(`${id}-${part}`, name, look[part], 13, fontWeight, fill, {
        textGrowth: "fixed-width",
        width: "fill_container",
        lineHeight: 1.5,
      });
    // Try now only once reconnecting takes long (founder, #121): it opens a connection now and resets the wait.
    const tryNow =
      state === "Still reconnecting"
        ? [
            {
              type: "ref",
              id: `${id}-try`,
              name: "Try now",
              ref: "button-ghost",
              height: 32,
              descendants: { "button-ghost-label": { content: "Try now" } },
            },
          ]
        : [];
    return component(
      id,
      "Feedback",
      "Connection banner",
      { State: state, Layout: layout },
      {
        width: stacked ? 320 : 960,
        layout: "horizontal",
        gap: "$spacing/3",
        padding: stacked
          ? ["$spacing/3", "$spacing/3", "$spacing/2", "$spacing/4"]
          : ["$spacing/1.5", "$spacing/2", "$spacing/1.5", "$spacing/4"],
        alignItems: stacked ? "start" : "center",
        cornerRadius: "$radius/lg",
        fill: look.fill,
        stroke: "$color/border",
        strokeWidth: 1,
        children: [
          // The lead keeps the glyph on the first line of text: as tall as the row in Inline, as a line in Stacked.
          {
            type: "frame",
            id: `${id}-lead`,
            name: "Lead",
            height: stacked ? 20 : 32,
            layout: "horizontal",
            alignItems: "center",
            children: [
              // While a connection is being opened, the dots of Conversation / Working dots say "working on it".
              look.glyph
                ? icon(`${id}-icon`, look.glyph, 16, "$color/foreground")
                : {
                    type: "frame",
                    id: `${id}-dots`,
                    name: "Working dots",
                    layout: "horizontal",
                    gap: "$spacing/1",
                    alignItems: "center",
                    children: [1, 0.6, 0.3].map((opacity, i) => ({
                      type: "frame",
                      id: `${id}-dot-${i + 1}`,
                      name: "Dot",
                      width: 5,
                      height: 5,
                      cornerRadius: "$radius/full",
                      fill: "$color/muted-foreground",
                      opacity,
                    })),
                  },
            ],
          },
          {
            type: "frame",
            id: `${id}-texts`,
            name: "Texts",
            width: "fill_container",
            layout: stacked ? "vertical" : "horizontal",
            gap: stacked ? "$spacing/0.5" : "$spacing/1.5",
            padding: stacked ? 0 : ["$spacing/1.5", 0],
            alignItems: "start",
            children: [
              stacked
                ? line("title", "Title", "500", "$color/foreground")
                : text(`${id}-title`, "Title", look.title, 13, "500", "$color/foreground", { lineHeight: 1.5 }),
              line("detail", "Detail", "400", "$color/muted-foreground"),
              // Stacked: Try now under the text, so the text keeps the whole width of a narrow column.
              ...(stacked
                ? tryNow.map((ref) => ({
                    ...ref,
                    // The ghost's own padding would push the label right of the text; pull it back to the text edge.
                    padding: [0, "$spacing/0.5"],
                  }))
                : []),
            ],
          },
          ...(stacked ? [] : tryNow),
        ],
      },
    );
  }),
);

// #21 (proposal): a workspace Owner reads a Room they are not in. The band takes the place of the composer, says
// why nothing can be written and offers to join; Joining and Failed follow the dialogs ("Enviando", "Erro da
// requisição" in docs/DESIGN.md): the button shows Loading, and the failure replaces the explanation with the reason.
const readOnlyLook = {
  Default: {
    text: "You're reading as a workspace Owner. Join to write and be mentioned.",
    color: "$color/muted-foreground",
    button: "button-default",
    label: "Join Room",
  },
  Joining: {
    text: "You're reading as a workspace Owner. Join to write and be mentioned.",
    color: "$color/muted-foreground",
    button: "button-default-loading",
    label: "Joining…",
  },
  Failed: {
    text: "Couldn't join. Try again.",
    color: "$color/destructive",
    button: "button-default",
    label: "Join Room",
  },
};
const readOnlyBars = Object.entries(readOnlyLook).map(([state, look]) => {
  const id = `read-only-bar-${state.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Read-only bar",
    { State: state },
    {
      width: 720,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: ["$spacing/2", "$spacing/2", "$spacing/2", "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/composer",
      fill: "$color/card",
      stroke: "$color/border",
      strokeWidth: 1,
      children: [
        icon(`${id}-icon`, "eye", 16, "$color/muted-foreground"),
        text(`${id}-title`, "Title", "Read-only", 13, "500", "$color/foreground"),
        text(`${id}-separator`, "Separator", "·", 13, "400", "$color/muted-foreground"),
        text(`${id}-text`, "Text", look.text, 13, "400", look.color, {
          textGrowth: "fixed-width",
          width: "fill_container",
          lineHeight: 1.5,
        }),
        {
          type: "ref",
          id: `${id}-action`,
          name: "Join",
          ref: look.button,
          descendants: { [`${look.button}-label`]: { content: look.label } },
        },
      ],
    },
  );
});

// shadcn Tabs: the screen puts the triggers in a muted frame (TabsList); the active one sits on the background.
const tabs = ["Default", "Active"].map((state) => {
  const id = `tab-${state.toLowerCase()}`;
  const active = state === "Active";
  return component(
    id,
    "Controls",
    "Tab",
    { State: state },
    {
      height: 30,
      layout: "horizontal",
      padding: [0, "$spacing/3"],
      alignItems: "center",
      justifyContent: "center",
      cornerRadius: "$radius/md",
      ...(active && { fill: "$color/background", stroke: "$color/border", strokeWidth: 1 }),
      children: [
        text(`${id}-label`, "Label", "Tab", 13, "500", active ? "$color/foreground" : "$color/muted-foreground"),
      ],
    },
  );
});

// shadcn Select trigger. The open list is a popover of Overlay / Menu item in the screen, the selected one checked.
const selects = ["Default", "Open"].map((state) => {
  const id = `select-${state.toLowerCase()}`;
  const open = state === "Open";
  return component(
    id,
    "Controls",
    "Select",
    { State: state },
    {
      width: 200,
      height: 36,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: [0, "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      fill: "$color/background",
      stroke: open ? "$color/ring" : "$color/input",
      strokeWidth: open ? 2 : 1,
      children: [
        text(`${id}-label`, "Label", "Select", 13, "400", "$color/foreground", {
          textGrowth: "fixed-width",
          width: "fill_container",
        }),
        icon(`${id}-chevron`, "chevron-down", 16, "$color/muted-foreground"),
      ],
    },
  );
});

// Manage → All rooms: one Room of the workspace, its admins and how many members; the badge marks the Rooms the
// viewer is a member of, and the screen turns it off on the others. The whole row opens the Room.
const roomRows = ["Default", "Active"].map((state) => {
  const id = `room-row-${state.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Room row",
    { State: state },
    {
      width: 880,
      // Fixed height so a row with the Member badge is as tall as one without.
      height: 44,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: ["$spacing/3", "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(state === "Active" && { fill: "$color/muted" }),
      children: [
        cell(`${id}-room`, "Room", "fill_container", [
          icon(`${id}-icon`, "hash", 16, "$color/muted-foreground"),
          text(`${id}-name`, "Name", "launch-plan", 13, "500", "$color/foreground"),
          {
            type: "ref",
            id: `${id}-badge`,
            name: "Badge",
            ref: "badge-secondary",
            descendants: { "badge-secondary-label": { content: "Member" } },
          },
        ]),
        cell(`${id}-admins`, "Admins", 280, [
          text(`${id}-admins-text`, "Admins", "Ana Souza, Bruno Lima", 13, "400", "$color/foreground", {
            textGrowth: "fixed-width",
            width: "fill_container",
          }),
        ]),
        cell(`${id}-members`, "Members", 96, [
          text(`${id}-members-text`, "Members", "5", 13, "400", "$color/foreground"),
        ]),
        icon(`${id}-open`, "chevron-right", 16, "$color/muted-foreground"),
      ],
    },
  );
});

// Manage → All rooms → Access log: who opened which Room without being a member, and when (one audit entry).
const accessLogRow = component(
  "access-log-row-default",
  "Room",
  "Access log row",
  { State: "Default" },
  {
    width: 880,
    layout: "horizontal",
    gap: "$spacing/4",
    padding: ["$spacing/3", "$spacing/3"],
    alignItems: "center",
    cornerRadius: "$radius/md",
    children: [
      cell("access-log-row-default-owner", "Owner", "fill_container", [
        { type: "ref", id: "access-log-row-default-avatar", name: "Avatar", ref: "avatar-person" },
        text("access-log-row-default-name", "Name", "Ana Souza", 13, "500", "$color/foreground"),
      ]),
      cell("access-log-row-default-room", "Room", 240, [
        icon("access-log-row-default-icon", "hash", 16, "$color/muted-foreground"),
        text("access-log-row-default-room-name", "Name", "launch-plan", 13, "400", "$color/foreground"),
      ]),
      cell("access-log-row-default-when", "Opened", 200, [
        text("access-log-row-default-opened", "Opened", "Oct 16, 2026 · 10:42", 13, "400", "$color/muted-foreground"),
      ]),
    ],
  },
);

// #170: the brand of the Branding file (Figma TH3kCy5BjnK2YdBaEINRW1). The wordmark is the typographic logo
// "Agora / Logotipo" (17:48), ivory on the mineral background and ink on light; the scene is the approved painted
// landscape of "Agora / Cena 01 / Hero" (58:44), kept as a file of the repository because the CSP allows only the
// page's own origin.
const SCENE_IMAGE = "../../apps/web/src/assets/brand/agora-landscape.webp";
const wordmarkColor = { Ivory: "$color/sidebar-foreground", Ink: "$color/foreground" };
const wordmarks = Object.entries(wordmarkColor).map(([color, fill]) => {
  const id = `wordmark-${color.toLowerCase()}`;
  return component(
    id,
    "Brand",
    "Wordmark",
    { Color: color },
    {
      layout: "horizontal",
      children: [
        text(`${id}-text`, "Agora", "Agora", 38, "400", fill, { fontFamily: "$font/serif", lineHeight: 1.02 }),
      ],
    },
  );
});
// Side: the left half of a wide auth page, the wordmark above and the brand line below. Top: the band above the
// form on a narrow screen, with the wordmark only. The shade keeps the ivory text readable on the bright painting.
const sceneSize = { Side: [640, 800], Top: [390, 184] };
const scenes = Object.entries(sceneSize).map(([layout, [width, height]]) => {
  const id = `scene-${layout.toLowerCase()}`;
  const side = layout === "Side";
  return component(
    id,
    "Brand",
    "Scene",
    { Layout: layout },
    {
      width,
      height,
      clip: true,
      layout: "vertical",
      justifyContent: side ? "space_between" : "center",
      alignItems: side ? "start" : "center",
      padding: side ? "$spacing/12" : "$spacing/6",
      fill: { type: "image", url: SCENE_IMAGE, mode: "cover" },
      children: [
        {
          type: "frame",
          id: `${id}-shade`,
          name: "Shade",
          layoutPosition: "absolute",
          x: 0,
          y: 0,
          width,
          height,
          fill: "$color/sidebar",
          opacity: 0.35,
        },
        {
          type: "ref",
          id: `${id}-wordmark`,
          name: "Wordmark",
          ref: "wordmark-ivory",
          descendants: { "wordmark-ivory-text": { fontSize: side ? 48 : 56 } },
        },
        ...(side
          ? [
              {
                type: "frame",
                id: `${id}-line`,
                name: "Brand line",
                width: "fill_container",
                layout: "vertical",
                gap: "$spacing/3",
                children: [
                  text(
                    `${id}-title`,
                    "Title",
                    "Great work.\nShared intelligence.",
                    44,
                    "400",
                    "$color/sidebar-foreground",
                    {
                      fontFamily: "$font/serif",
                      lineHeight: 1.1,
                    },
                  ),
                  text(
                    `${id}-caption`,
                    "Caption",
                    "People and agents, working together.",
                    16,
                    "400",
                    "$color/sidebar-foreground",
                    {
                      lineHeight: 1.45,
                    },
                  ),
                ],
              },
            ]
          : []),
      ],
    },
  );
});

// #176: the agent working design approved in Figma (#103 round 3, #111), migrated as is. Figma measures in px map to
// the nearest step of this scale; where no step matches, design/176-agent-working/README.md lists the change.
// 13 px text sits on a 20 px line and 12 px text on an 18 px line, as in Figma.
const LINE_13 = 20 / 13;
const LINE_12 = 1.5;

const agentAvatar = component(
  "avatar-agent",
  "People",
  "Avatar",
  { Kind: "Agent", Presence: "None" },
  {
    width: 32,
    height: 32,
    layout: "horizontal",
    justifyContent: "center",
    alignItems: "center",
    cornerRadius: "$radius/full",
    fill: "$color/agent-tint",
    children: [text("avatar-agent-initials", "Initials", "AT", 12, "400", "$color/primary")],
  },
);

// Three dots that read as "working…". In code they pulse in sequence (1.2 s loop); with reduced motion they stay still.
const workingDots = component(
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

const stepPulse = component(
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

const runSteps = ["Done", "Current"].map((state) => {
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
const replyQuote = component(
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

// #176 (proposal, founder's acceptance pending): the "Agent" badge of #16 as its own variant, with the look the
// Actor=Agent bubble approved in #111 already carries, so the Members panel and other lists reuse it.
const agentBadge = component(
  "badge-agent",
  "Controls",
  "Badge",
  { Variant: "Agent" },
  {
    // Figma pads it 1 × 6 px on a 20 px line; a fixed height keeps that without a 1 px step.
    height: 20,
    layout: "horizontal",
    padding: [0, "$spacing/1.5"],
    gap: "$spacing/1",
    alignItems: "center",
    cornerRadius: "$radius/sm",
    fill: "$color/agent-tint",
    children: [
      icon("badge-agent-icon", "bot", 12, "$color/primary", { enabled: false }),
      text("badge-agent-label", "Label", "Agent", 12, "400", "$color/primary"),
    ],
  },
);

// The agent's message (#111): the bubble hugs its text up to 540 px, the badge follows the name, no agent version.
// A .pen frame has no maximum width, so the bubble is drawn at its maximum, 540 px like the person bubble, and the text
// wraps inside it; a screen with a short answer hugs it by setting the bubble to fit_content and the text to auto.
const agentBubble = component(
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
const link = (id, name, content) => text(id, name, content, 13, "500", "$color/primary", { lineHeight: LINE_13 });
const workingLines = ["Inline", "Pinned"].flatMap((placement) =>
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
const queueItems = Object.entries(itemLook).map(([state, look]) => {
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
const queues = Object.entries(queueLook).map(([queue, groups]) => {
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
const activityHeader = component(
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

// #176 (proposal, founder's acceptance pending): Detail=Description of the #17 Agent row, with the catalogue
// description as the secondary line, the agent avatar and the Agent badge of the #111 bubble.
const describedAgentRows = ["Default", "Active"].map((state) => {
  const id = `agent-row-${state.toLowerCase()}-description`;
  return component(
    id,
    "Room",
    "Agent row",
    { State: state, Detail: "Description" },
    {
      width: 312,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: ["$spacing/2", "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      ...(state === "Active" && { fill: "$color/muted" }),
      children: [
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-agent" },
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
                { type: "ref", id: `${id}-badge`, name: "Agent badge", ref: "badge-agent" },
                {
                  type: "ref",
                  id: `${id}-archived`,
                  name: "Archived badge",
                  ref: "agent-badge-archived",
                  enabled: false,
                },
              ],
            },
            text(
              `${id}-description`,
              "Description",
              "Summarizes threads and drafts from the Library",
              12,
              "400",
              "$color/muted-foreground",
              {
                textGrowth: "fixed-width",
                width: "fill_container",
              },
            ),
          ],
        },
        {
          type: "ref",
          id: `${id}-menu`,
          name: "Row menu",
          ref: "button-ghost-icon",
          ...(state === "Active" && { fill: "$color/secondary" }),
        },
      ],
    },
  );
});

// Lay the components out in rows so the library is readable on the canvas.
// #17: agents in a Room and mentions. Proposals, named by what they are; the screens are in design/17-agents/.
// The mark beside an agent's name wherever it shows (#16), and the one of an agent archived in Library.
const agentBadgeLook = {
  Agent: { fill: "$color/secondary", label: "Agent" },
  Archived: { stroke: "$color/border", label: "Archived" },
};
const agentBadges = Object.entries(agentBadgeLook).map(([kind, look]) => {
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

// An agent in the Members panel, after Room / Member row: one line with the name and the Agent badge; the Archived
// badge turns on for an agent archived in Library. Only an admin has the menu, with "Remove from Room".
const agentRows = ["Default", "Active"].map((state) => {
  const id = `agent-row-${state.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Agent row",
    { State: state, Detail: "None" },
    {
      width: 312,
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
          ref: "avatar-person",
          descendants: { "avatar-person-initials": { content: "AT" } },
        },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/1.5",
          alignItems: "center",
          children: [
            text(`${id}-name`, "Name", "Atlas", 14, "500", "$color/foreground"),
            { type: "ref", id: `${id}-badge`, name: "Agent badge", ref: "agent-badge-agent" },
            { type: "ref", id: `${id}-archived`, name: "Archived badge", ref: "agent-badge-archived", enabled: false },
          ],
        },
        {
          type: "ref",
          id: `${id}-menu`,
          name: "Row menu",
          ref: "button-ghost-icon",
          ...(state === "Active" && { fill: "$color/secondary" }),
        },
      ],
    },
  );
});

// Someone who can be mentioned, in the list over the composer and in Add agent: avatar, name, the Agent badge for an
// agent, and a secondary line (off in the mention list). Add agent turns the check on for an agent chosen.
const mentionOptions = ["Agent", "Person"].flatMap((kind) =>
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
            ref: "avatar-person",
            descendants: { "avatar-person-initials": { content: kind === "Agent" ? "AT" : "AS" } },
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
      [`mention-option-${kind}-${active ? "active" : "default"}-avatar/avatar-person-initials`]: { content: initials },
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
const mentionLists = [
  mentionList("Default", null, everyone),
  mentionList("No agents", "No agents in this Room yet.", [
    ["person", true, "Ana Souza", "AS"],
    ["person", false, "Bruno Lima", "BL"],
  ]),
];
// #93 (copy of production, #17): the other states of the list, as mention-list.tsx shows them. Filtering is "@a"; Keyboard,
// the arrows moved down to the third row; No matching agents is "@b", which finds a person and no agent; No results,
// a query that finds no one.
const mentionListStates = [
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
const mentions = ["Agent", "Person"].flatMap((kind) =>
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

// The composer with the mention button: "@" opens the list, as typing "@" does.
const mentionComposer = component(
  "composer-with-mention-button",
  "Room",
  "Composer",
  { State: "With mention button" },
  {
    width: 720,
    height: 112,
    layout: "vertical",
    gap: "$spacing/4",
    padding: "$spacing/4",
    cornerRadius: "$radius/composer",
    fill: "$color/background",
    stroke: "$color/border",
    strokeWidth: 1,
    children: [
      text(
        "composer-with-mention-button-placeholder",
        "Placeholder",
        "Message #general…",
        14,
        "400",
        "$color/muted-foreground",
      ),
      {
        type: "frame",
        id: "composer-with-mention-button-actions",
        name: "Actions",
        width: "fill_container",
        height: 36,
        layout: "horizontal",
        gap: "$spacing/3",
        alignItems: "center",
        justifyContent: "space_between",
        children: [
          {
            type: "ref",
            id: "composer-with-mention-button-mention",
            name: "Mention someone",
            ref: "button-ghost-icon",
            descendants: { "button-ghost-icon-glyph": { icon: "at-sign", name: "Icon / Lucide / at-sign" } },
          },
          { type: "ref", id: "composer-with-mention-button-send", name: "Send", ref: "button-icon" },
        ],
      },
    ],
  },
);

// #93 (copy of production, #17 and #111): the composer as composer.tsx draws it, with the mention button. Drafting
// has a mention of an agent and of a person, highlighted behind the text; the line above says what to fix in red
// (Error empty, Error too long) or how long the message may be (Near limit), with the counter from 19,000 characters,
// red only over 20,000. The text field has the focus (autoFocus), so the box draws the border and the ring of
// composer.tsx (focus-within): two pixels in ring, or in destructive on an error.
const LINE_14 = 1.5;
const draftLine = (id, pieces) => ({
  type: "frame",
  id: `${id}-draft`,
  name: "Draft",
  width: "fill_container",
  layout: "horizontal",
  alignItems: "center",
  children: pieces.map((piece, i) =>
    typeof piece === "string"
      ? text(`${id}-draft-${i + 1}`, "Text", piece, 14, "400", "$color/foreground", { lineHeight: LINE_14 })
      : {
          type: "ref",
          id: `${id}-draft-${i + 1}`,
          name: "Mention",
          ref: `mention-${piece.kind}-composer`,
          descendants: { [`mention-${piece.kind}-composer-name`]: { content: piece.name } },
        },
  ),
});
const composerBox = (id, content, error) => ({
  width: "fill_container",
  height: 112,
  layout: "vertical",
  gap: "$spacing/4",
  padding: "$spacing/4",
  cornerRadius: "$radius/composer",
  fill: "$color/background",
  stroke: error ? "$color/destructive" : "$color/ring",
  strokeWidth: 2,
  children: [
    content,
    {
      type: "frame",
      id: `${id}-actions`,
      name: "Actions",
      width: "fill_container",
      height: 36,
      layout: "horizontal",
      gap: "$spacing/3",
      alignItems: "center",
      justifyContent: "space_between",
      children: [
        {
          type: "ref",
          id: `${id}-mention`,
          name: "Mention someone",
          ref: "button-ghost-icon",
          descendants: { "button-ghost-icon-glyph": { icon: "at-sign", name: "Icon / Lucide / at-sign" } },
        },
        { type: "ref", id: `${id}-send`, name: "Send", ref: "button-icon" },
      ],
    },
  ],
});
const longDraft = (id) =>
  text(
    `${id}-draft`,
    "Text",
    "Here is the whole launch brief, pasted from the doc: goals, scope, timeline, risks and every open question…",
    14,
    "400",
    "$color/foreground",
    { lineHeight: LINE_14 },
  );
const composerNotes = {
  "Error empty": { note: "Write a message before sending it.", error: true },
  "Error too long": { note: "This message is too long. Shorten it to send.", counter: "20,412 / 20,000", error: true },
  "Near limit": { note: "Messages can have up to 20,000 characters.", counter: "19,240 / 20,000", error: false },
};
const composerStates = [
  component(
    "composer-drafting",
    "Room",
    "Composer",
    { State: "Drafting" },
    {
      ...composerBox(
        "composer-drafting",
        draftLine("composer-drafting", [
          "Can ",
          { kind: "agent", name: "@Atlas" },
          " review the timeline with ",
          { kind: "person", name: "@Ana Souza" },
          " before Friday?",
        ]),
        false,
      ),
      width: 720,
    },
  ),
  ...Object.entries(composerNotes).map(([state, { note, counter, error }]) => {
    const id = `composer-${state}`.toLowerCase().replaceAll(" ", "-");
    const look = error ? ["500", "$color/destructive"] : ["400", "$color/muted-foreground"];
    return component(
      id,
      "Room",
      "Composer",
      { State: state },
      {
        width: 720,
        layout: "vertical",
        gap: "$spacing/2",
        children: [
          {
            type: "frame",
            id: `${id}-note`,
            name: "Note",
            width: "fill_container",
            layout: "horizontal",
            gap: "$spacing/3",
            alignItems: "center",
            justifyContent: "space_between",
            children: [
              text(`${id}-note-text`, "Text", note, 12, ...look, { lineHeight: LINE_12 }),
              ...(counter
                ? [text(`${id}-note-counter`, "Counter", counter, 12, ...look, { lineHeight: LINE_12 })]
                : []),
            ],
          },
          {
            type: "frame",
            id: `${id}-box`,
            name: "Box",
            ...composerBox(
              id,
              state === "Error empty"
                ? text(`${id}-placeholder`, "Placeholder", "Message #general…", 14, "400", "$color/muted-foreground")
                : longDraft(id),
              error,
            ),
          },
        ],
      },
    );
  }),
];

// An agent put in the Room or taken out of it, as the other changes of the Room: the icon tells which.
const agentLines = [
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

// A Room in the sidebar's list: Selected is the Room open; Mentioned=Yes puts the "@" of a mention not seen yet.
// #176 (proposal, founder's acceptance pending): Working=Yes puts the working dots after the name while an agent has a
// run in that Room, in the sidebar's own colour so they read on the dark surface. With both, the dots come first and
// the "@" keeps the right edge it has alone: the mention asks for the person, the dots only report.
const roomItems = ["Default", "Selected"].flatMap((state) =>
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

// #178: Library → Agents. An agent of the catalog: who (avatar, name with the Agent badge, description), its model and
// the actions of the person who may manage it. Kind=Workspace ends in the row menu (Edit, Archive), Active while the
// menu is open; Kind=Archived ends in Restore, its only action, so it shows instead of hiding in a menu. The screen
// turns the menu or Restore off (`-menu`, `-restore`, enabled:false) for a person who may not manage agents. The
// rest of the row opens the agent profile.
const agentBadgeRef = (id) => ({ type: "ref", id, name: "Agent badge", ref: "agent-badge-agent" });
const agentCatalogRows = [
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
            ref: "avatar-person",
            descendants: { "avatar-person-initials": { content: "AT" } },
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
const agentProfiles = ["Workspace", "Archived"].map((kind) => {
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
              ref: "avatar-person",
              descendants: { "avatar-person-initials": { content: "AT" } },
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

// #179 (proposal, founder's acceptance pending): "Skip to conversation", the first Tab stop of a Room. Hidden until it
// has the focus, so the only state drawn is Focused: the Outline button's border and fill, the field's ring stroke,
// and the shadcn focus ring (`ring-ring/50`, 3 px). It sits over the
// top left corner of the sidebar, 12 px from each edge (design/179-skip-link/).
// pen.dev takes opacity only in the hex, so the Tailwind `ring/50` is a variable derived from `ring` (docs/DESIGN.md).
variables["color/ring-50"] = { type: "color", value: `${colors.ring}80` };
const skipLink = component(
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
const profileButtons = ["Default", "Open"].map((state) => {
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

// #22 (proposal, founder's acceptance pending): one run in Manage → Runs. The agent with its version and model, the
// Room, who asked, how long it took, its steps, its tokens (input / output), its estimated cost and how it ended: a
// Badge with the state and, when it stopped or failed, the reason in muted text. Ids, counts and states only, never
// anything of the conversation (design/22-runs/).
const runRow = component(
  "run-row-default",
  "Agents",
  "Run row",
  { State: "Default" },
  {
    width: 1040,
    height: 52,
    layout: "horizontal",
    gap: "$spacing/4",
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
      cell("run-row-default-room", "Room", 144, [
        icon("run-row-default-room-icon", "hash", 16, "$color/muted-foreground"),
        text("run-row-default-room-name", "Name", "launch-plan", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-requester", "Asked by", 128, [
        text("run-row-default-requester-name", "Name", "Ana Souza", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-duration", "Duration", 72, [
        text("run-row-default-duration-text", "Duration", "1m 12s", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-steps", "Steps", 48, [
        text("run-row-default-steps-text", "Steps", "3", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-tokens", "Tokens", 104, [
        text("run-row-default-tokens-text", "Tokens", "12.4k / 860", 13, "400", "$color/foreground"),
      ]),
      cell("run-row-default-cost", "Cost", 72, [
        text("run-row-default-cost-text", "Cost", "$0.0318", 13, "500", "$color/foreground"),
      ]),
      cell("run-row-default-state", "State", 176, [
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
      ]),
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
const workHeaders = headerVariants.map(([context, rename, online]) => {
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

// #95 (proposal): the faces of a Room with the excess as a count. Who=Online is the group of Work / Header, drawn as
// it is there: up to three faces with the presence dot (#138). Who=Room is everyone in the Room, agents first, so a
// crowded Room still shows its agents; up to five faces, and it is a button that opens the Members panel, so it keeps
// the room of a focus ring. More=Yes is the excess: the faces past the limit become "+n".
const groupLook = {
  Online: { limit: 3, faces: ["AN", "BL", "MC"].map((initials) => ["avatar-person-online", initials]), total: 5 },
  Room: {
    limit: 5,
    faces: [
      ["avatar-agent", "AT"],
      ["avatar-person", "AN"],
      ["avatar-person", "BL"],
      ["avatar-person", "CD"],
      ["avatar-person", "DR"],
    ],
    total: 9,
  },
};
const peopleGroups = ["Room", "Online"].flatMap((who) =>
  ["Yes", "No"].map((more) => {
    const look = groupLook[who];
    const id = `people-group-${who}-more-${more}`.toLowerCase();
    // More=No is a Room under the limit: one face fewer than it, so the group does not read as cut.
    const faces = more === "Yes" ? look.faces : look.faces.slice(0, look.limit - 1);
    return component(
      id,
      "Room",
      "People group",
      { Who: who, More: more },
      {
        layout: "horizontal",
        gap: "$spacing/1",
        alignItems: "center",
        ...(who === "Room" && { padding: "$spacing/1", cornerRadius: "$radius/full" }),
        children: [
          ...faces.map(([ref, initials], i) => ({
            type: "ref",
            id: `${id}-face-${i + 1}`,
            name: "Avatar",
            ref,
            descendants: { [`${ref}-initials`]: { content: initials } },
          })),
          ...(more === "Yes"
            ? [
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
                  children: [
                    text(`${id}-more-count`, "Count", `+${look.total - look.limit}`, 12, "400", "$color/foreground"),
                  ],
                },
              ]
            : []),
        ],
      },
    );
  }),
);

// #92 (proposal, founder's acceptance pending): the day between two messages of different days, in the time zone of
// who reads. The centered muted label the approved screens of #111 already draw as "Today" (design/176-agent-working),
// as its own component; Day=Date reads as the weekday and the date, with the year only when it is not this year
// (design/92-day-separator/).
const dayLabel = { Today: "Today", Yesterday: "Yesterday", Date: "Wednesday, October 14" };
const daySeparators = Object.entries(dayLabel).map(([day, label]) => {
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

// #89: the sidebar as it is in production (apps/web, app-sidebar.tsx), copied, not redesigned. The sizes are the
// ones the running app measures; the texts keep its line heights (13/19.5, 12/18, 11/17).
// The Tailwind `sidebar-foreground/64` of "No Rooms yet" is a variable derived from the token (docs/DESIGN.md).
variables["color/sidebar-foreground-64"] = { type: "color", value: `${colors["sidebar-foreground"]}a3` };

// One link of the sidebar: a page of Manage, and the row of a Room in production (the "@" of a mention follows the
// label there). Active is the page or the Room open, in the sidebar's primary colour.
// #91: Mentioned and Working are axes added after these two, which keep their ids and drawing as Mentioned=No,
// Working=No (the variants with a signal are `navRoomItems`, below).
const navItems = ["Default", "Active"].map((state) => {
  const id = `nav-item-${state.toLowerCase()}`;
  const color = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-foreground";
  return component(
    id,
    "Navigation",
    "Item",
    { State: state, Mentioned: "No", Working: "No" },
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
const navRoomItems = ["Default", "Active"].flatMap((state) =>
  [
    ["Yes", "No"],
    ["No", "Yes"],
    ["Yes", "Yes"],
  ].map(([mentioned, working]) => {
    const kind = [mentioned === "Yes" && "mentioned", working === "Yes" && "working"].filter(Boolean).join("-");
    const id = `nav-item-${state.toLowerCase()}-${kind}`;
    const color = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-foreground";
    const signal = state === "Active" ? "$color/sidebar-primary-foreground" : "$color/sidebar-primary";
    return component(
      id,
      "Navigation",
      "Item",
      { State: state, Mentioned: mentioned, Working: working },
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
          text(`${id}-label`, "Label", "Launch plan", 13, "500", color, {
            lineHeight: 1.5,
            textGrowth: "fixed-width",
            width: "fill_container",
          }),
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
          ...(mentioned === "Yes"
            ? [text(`${id}-mention`, "Mention", "@", 13, "600", signal, { lineHeight: 20 / 13 })]
            : []),
        ],
      },
    );
  }),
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

// Lay the components out in rows so the library is readable on the canvas.
const rows = [
  buttons,
  [...badges, ...avatars, onlineAvatar, ...chips],
  rowsOfPeople.slice(0, 2),
  rowsOfPeople.slice(2),
  menuItems,
  [...fields, ...notices, ...connectionBanners.slice(0, 4)],
  dialogs.slice(0, 6),
  dialogs.slice(6),
  bubbles,
  composers,
  [panelHeader, ...memberRows],
  systemLines.slice(0, 3),
  [...systemLines.slice(3), ...typingLines],
  connectionBanners.slice(4),
  [...agentBadges, ...agentRows, ...roomItems],
  mentionOptions,
  [...mentionLists],
  [...mentions, mentionComposer],
  agentLines,
  readOnlyBars.slice(0, 2),
  [readOnlyBars[2], ...tabs, ...selects],
  roomRows,
  [accessLogRow],
  // The Side scene and the Agent profile are taller than the 400 of a row.
  [...wordmarks, ...scenes, ...agentCatalogRows, ...agentProfiles],
  [],
  [],
  // #176: the queue is taller than a row, so it gets two.
  [agentAvatar, workingDots, stepPulse, ...runSteps, replyQuote, agentBadge, agentBubble],
  workingLines.slice(0, 5),
  workingLines.slice(5),
  queueItems.slice(0, 3),
  queueItems.slice(3),
  queues,
  [],
  [activityHeader, ...describedAgentRows],
  [skipLink, ...profileButtons],
  [runRow],
  workHeaders.slice(0, 3),
  workHeaders.slice(3),
  peopleGroups,
  daySeparators,
  // #93: below everything else, so no component above moves.
  composerStates.slice(0, 2),
  composerStates.slice(2),
  mentionListStates.slice(0, 2),
  mentionListStates.slice(2),
  // #89: the AppSidebar is 900 tall, so it takes three rows.
  navItems,
  appSidebars,
  [],
  [],
  // #91: below everything else, so no component above moves.
  navRoomItems,
  roomLists,
];
let y = 0;
for (const row of rows) {
  let x = 0;
  for (const node of row) {
    Object.assign(node, { x, y });
    x += (typeof node.width === "number" ? node.width : 600) + 80;
  }
  y += 400;
}

const doc = { version: "2.21", variables, children: rows.flat() };
writeFileSync(join(here, "agora.lib.pen"), `${JSON.stringify(doc, null, 2)}\n`);
process.stdout.write(`agora.lib.pen: ${Object.keys(variables).length} variables, ${doc.children.length} components\n`);

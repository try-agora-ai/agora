// Spike #130: writes agora.lib.pen straight as JSON, without the pen.dev app.
// Variables come from the hex :root block of apps/web/src/index.css, named as in docs/DESIGN.md ("Variáveis").
// Variants live in `metadata`, as the Zoppy design system does: pen.dev has no native variant sets.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../../apps/web/src/index.css"), "utf8");

// The last :root block holds the Agora values; the first one is the shadcn default it overrides.
const roots = [...css.matchAll(/:root\s*{([^}]*)}/g)];
const root = roots.at(-1)[1];
const declarations = Object.fromEntries([...root.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

const variables = {};
for (const [name, value] of Object.entries(declarations)) {
  if (value.startsWith("#")) variables[`color/${name}`] = { type: "color", value };
}

// --radius and the shadcn multipliers in the @theme block; 1rem = 16px.
const radius = Number.parseFloat(declarations.radius) * 16;
const radii = { sm: 0.6, md: 0.8, lg: 1, xl: 1.4, "2xl": 1.8 };
for (const [size, factor] of Object.entries(radii)) {
  variables[`radius/${size}`] = { type: "number", value: Math.round(radius * factor * 10) / 10 };
}
variables["radius/full"] = { type: "number", value: 9999 };
variables["radius/composer"] = { type: "number", value: Number.parseFloat(declarations["composer-radius"]) };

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
    { Side: side, State: state },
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
    { State: state },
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
const mentionLists = ["Default", "No agents"].map((state) => {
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
  const options =
    state === "Default"
      ? [
          option(1, "agent", true, "Atlas", "AT"),
          option(2, "agent", false, "Nova", "NO"),
          option(3, "person", false, "Ana Souza", "AS"),
          option(4, "person", false, "Bruno Lima", "BL"),
        ]
      : [option(1, "person", true, "Ana Souza", "AS"), option(2, "person", false, "Bruno Lima", "BL")];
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
            ...(state === "No agents"
              ? [
                  {
                    type: "frame",
                    id: `${id}-note`,
                    name: "Note",
                    width: "fill_container",
                    padding: ["$spacing/2", "$spacing/3"],
                    children: [
                      text(
                        `${id}-note-text`,
                        "Text",
                        "No agents in this Room yet.",
                        12,
                        "400",
                        "$color/muted-foreground",
                      ),
                    ],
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
});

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
const roomItems = ["Default", "Selected"].flatMap((state) =>
  ["No", "Yes"].map((mentioned) => {
    const id = `room-item-${state}-${mentioned === "Yes" ? "mentioned" : "plain"}`.toLowerCase();
    return component(
      id,
      "Navigation",
      "Room item",
      { State: state, Mentioned: mentioned },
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
const agentBadge = (id) => ({ type: "ref", id, name: "Agent badge", ref: "agent-badge-agent" });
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
                  agentBadge(`${id}-badge`),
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
                    agentBadge(`${id}-badge`),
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
  // Last row: the Side scene and the Agent profile are taller than the 400 of a row.
  [...wordmarks, ...scenes, ...agentCatalogRows, ...agentProfiles],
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

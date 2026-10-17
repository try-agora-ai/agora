import { component, icon, text } from "./nodes.mjs";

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

export const buttons = [
  ...Object.keys(buttonLook).map((kind) => button(kind, "Default")),
  button("Default", "Loading"),
  button("Destructive", "Loading"),
  iconButton("Default", "arrow-up", 36, "$color/primary", "$color/primary-foreground"),
  iconButton("Ghost", "ellipsis", 32, undefined, "$color/muted-foreground"),
];

// #123: People and invites, menus, the invite chips and the dialog. Named by what they are, not by the screen
// that first used them, so the whole app reuses them (founder's decision on #123).
const badgeLook = {
  Secondary: { fill: "$color/secondary", label: "$color/foreground" },
  Outline: { stroke: "$color/border", label: "$color/muted-foreground" },
  Accent: { fill: "$color/accent", label: "$color/accent-foreground" },
  Destructive: { stroke: "$color/destructive", label: "$color/destructive" },
};

export const badges = Object.entries(badgeLook).map(([kind, look]) => {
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

export const chips = Object.entries(chipLook).map(([state, look]) => {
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

export const fields = Object.entries(fieldStroke).map(([state, stroke]) => {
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

// shadcn Tabs: the screen puts the triggers in a muted frame (TabsList); the active one sits on the background.
export const tabs = ["Default", "Active"].map((state) => {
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
export const selects = ["Default", "Open"].map((state) => {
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

// #176 (proposal, founder's acceptance pending): the "Agent" badge of #16 as its own variant, with the look the
// Actor=Agent bubble approved in #111 already carries, so the Members panel and other lists reuse it.
export const agentBadge = component(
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

export const rows = [];

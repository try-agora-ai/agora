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
for (const step of [0.5, 1, 1.5, 2, 3, 4, 4.5, 5, 6, 7, 8]) {
  variables[`spacing/${step}`] = { type: "number", value: step * 4 };
}
variables["font/sans"] = { type: "string", value: "DM Sans" };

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

const buttonLook = {
  Default: { fill: "$color/primary", label: "$color/primary-foreground" },
  Outline: { fill: "$color/background", stroke: "$color/border", label: "$color/foreground" },
  Ghost: { label: "$color/primary" },
};
const buttons = Object.entries(buttonLook).map(([kind, look]) =>
  component(
    `button-${kind.toLowerCase()}`,
    "Controls",
    "Button",
    { Variant: kind, Size: "Default" },
    {
      height: 40,
      layout: "horizontal",
      padding: [0, "$spacing/4"],
      gap: "$spacing/2",
      alignItems: "center",
      cornerRadius: "$radius/sm",
      ...(look.fill && { fill: look.fill }),
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [text(`button-${kind.toLowerCase()}-label`, "Label", "Button", 13, "500", look.label)],
    },
  ),
);
buttons.push(
  component(
    "button-icon",
    "Controls",
    "Button",
    { Variant: "Default", Size: "Icon" },
    {
      width: 36,
      height: 36,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/md",
      fill: "$color/primary",
      children: [
        {
          type: "icon",
          id: "button-icon-glyph",
          name: "Icon / Lucide / arrow-up",
          library: "lucide",
          icon: "arrow-up",
          width: 20,
          height: 20,
          fill: "$color/primary-foreground",
        },
      ],
    },
  ),
);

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
].map(([side, state]) => {
  const id = `message-${side}-${state}`.toLowerCase().replace(" ", "-");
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
    ...(state !== "Default" && { opacity: 0.7 }),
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
      ...(state === "Default"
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

// Lay the components out in rows so the library is readable on the canvas.
const rows = [buttons, bubbles, composers];
let y = 0;
for (const row of rows) {
  let x = 0;
  for (const node of row) {
    Object.assign(node, { x, y });
    x += (typeof node.width === "number" ? node.width : 600) + 80;
  }
  y += 240;
}

const doc = { version: "2.21", variables, children: rows.flat() };
writeFileSync(join(here, "agora.lib.pen"), `${JSON.stringify(doc, null, 2)}\n`);
process.stdout.write(`agora.lib.pen: ${Object.keys(variables).length} variables, ${doc.children.length} components\n`);

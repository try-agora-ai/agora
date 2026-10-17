export const text = (id, name, content, fontSize, fontWeight, fill, extra = {}) => ({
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

export const component = (id, area, title, variant, body) => ({
  type: "frame",
  id,
  name: `${area} / ${title} / ${Object.entries(variant)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
  reusable: true,
  metadata: { type: "agora", component: `${area} / ${title}`, variant },
  ...body,
});

export const icon = (id, name, size, fill, extra = {}) => ({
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

export const avatar = (id) => ({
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

// The two lists in Manage → Members share the columns: who, role, a third column and the row menu.
export const cell = (id, name, width, children) => ({
  type: "frame",
  id,
  name,
  width,
  layout: "horizontal",
  gap: "$spacing/2",
  alignItems: "center",
  children,
});

// #176: the agent working design approved in Figma (#103 round 3, #111), migrated as is. Figma measures in px map to
// the nearest step of this scale; where no step matches, design/176-agent-working/README.md lists the change.
// 13 px text sits on a 20 px line and 12 px text on an 18 px line, as in Figma.
export const LINE_13 = 20 / 13;

export const LINE_12 = 1.5;

export const link = (id, name, content) =>
  text(id, name, content, 13, "500", "$color/primary", { lineHeight: LINE_13 });

import { avatar, component, icon, LINE_12, LINE_13, text } from "./nodes.mjs";

// #241 (proposal, founder's acceptance pending): Library → Collections (design/241-library-collections/). Only an
// Owner builds a Collection and gives access to it, person by person (epic #2); a member sees the Collections they
// were given access to.

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const tile = (id, glyph) => ({
  type: "frame",
  id,
  name: "Icon",
  width: 40,
  height: 40,
  layout: "horizontal",
  justifyContent: "center",
  alignItems: "center",
  cornerRadius: "$radius/md",
  fill: "$color/muted",
  children: [icon(`${id}-glyph`, glyph, 20, "$color/muted-foreground")],
});

const texts = (id, name, meta, nameWeight = "600") => ({
  type: "frame",
  id: `${id}-texts`,
  name: "Texts",
  width: "fill_container",
  layout: "vertical",
  gap: "$spacing/0.5",
  children: [
    text(`${id}-name`, "Name", name, 14, nameWeight, "$color/foreground", { lineHeight: 1.5 }),
    text(`${id}-meta`, "Meta", meta, 13, "400", "$color/muted-foreground", {
      textGrowth: "fixed-width",
      width: "fill_container",
      lineHeight: LINE_13,
    }),
  ],
});

const fact = (id, name, glyph, content, width) => ({
  type: "frame",
  id,
  name,
  width,
  layout: "horizontal",
  gap: "$spacing/2",
  alignItems: "center",
  children: [
    icon(`${id}-icon`, glyph, 16, "$color/muted-foreground"),
    text(`${id}-text`, "Text", content, 13, "400", "$color/muted-foreground", { lineHeight: LINE_13 }),
  ],
});

// One Collection in Library → Collections. An Owner sees every Collection of the workspace, with who has access, in
// how many Rooms it is and the row menu (Edit, Remove); a member sees only those given to them, and by whom.
const rowLook = {
  Owner: { access: ["users", "4 people have access"], rooms: true, menu: true },
  Member: { access: ["user-check", "Access given by Ana Lima on Oct 5, 2026"], rooms: false, menu: false },
};

const collectionRows = Object.entries(rowLook).map(([view, look]) => {
  const id = `collection-row-${slug(view)}`;
  return component(
    id,
    "Collections",
    "Collection row",
    { View: view },
    {
      width: 1080,
      height: 72,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: [0, "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        tile(`${id}-tile`, "layers"),
        texts(id, "Product docs", "From Notion and Google Drive · 5 items"),
        fact(`${id}-access`, "Access", look.access[0], look.access[1], look.rooms ? 240 : 360),
        { ...fact(`${id}-rooms`, "Rooms", "hash", "In 2 Rooms", 160), enabled: look.rooms },
        {
          type: "ref",
          id: `${id}-menu`,
          name: "Row menu",
          ref: "button-ghost-icon",
          enabled: look.menu,
        },
      ],
    },
  );
});

// What a Collection picks, in the editor and on its page: a page or a database of Notion, a folder of Google Drive,
// a file, or a whole Connection. Missing is something that was deleted at the source after it was picked: it stays
// listed, marked, so the Owner sees why it is no longer searched (#241). The page of the Collection turns off the
// remove button (`-remove`).
const itemLook = {
  Default: { name: "$color/foreground" },
  Missing: { name: "$color/muted-foreground", badge: "Deleted in Notion" },
};

const selectedItems = Object.entries(itemLook).map(([state, look]) => {
  const id = `selected-item-${slug(state)}`;
  return component(
    id,
    "Collections",
    "Selected item",
    { State: state },
    {
      width: 400,
      height: 52,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: [0, "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        icon(`${id}-icon`, "file-text", 16, "$color/muted-foreground"),
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", look.badge ? "Pricing 2025" : "Roadmap", 14, "500", look.name, {
              textGrowth: "fixed-width",
              width: "fill_container",
              lineHeight: 1.5,
            }),
            text(`${id}-path`, "Path", "Notion · Product wiki", 12, "400", "$color/muted-foreground", {
              lineHeight: LINE_12,
            }),
          ],
        },
        ...(look.badge
          ? [
              {
                type: "ref",
                id: `${id}-badge`,
                name: "State",
                ref: "badge-destructive",
                descendants: {
                  "badge-destructive-label": { content: look.badge },
                  "badge-destructive-icon": {
                    enabled: true,
                    icon: "circle-alert",
                    name: "Icon / Lucide / circle-alert",
                  },
                },
              },
            ]
          : []),
        {
          type: "ref",
          id: `${id}-remove`,
          name: "Remove",
          ref: "button-ghost-icon",
          descendants: { "button-ghost-icon-glyph": { icon: "x", name: "Icon / Lucide / x" } },
        },
      ],
    },
  );
});

// A person who has access to a Collection, on its page. An Owner always has access, so the row says so and has no
// action; a member's row says who gave the access and when, and has Remove (#2: access is given person by person).
const accessLook = {
  Person: { initials: "BC", name: "Bruno Costa", email: "bruno@acme.com", detail: "Given by Ana Lima on Oct 5, 2026" },
  Owner: { initials: "AL", name: "Ana Lima", email: "ana@acme.com", detail: "Owners always have access" },
};

const accessRows = Object.entries(accessLook).map(([kind, look]) => {
  const id = `access-row-${slug(kind)}`;
  const owner = kind === "Owner";
  return component(
    id,
    "Collections",
    "Access row",
    { Kind: kind },
    {
      width: 1080,
      height: 64,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: [0, "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        {
          ...avatar(`${id}-avatar`),
          children: [text(`${id}-avatar-initials`, "Initials", look.initials, 12, "500", "$color/foreground")],
        },
        texts(id, look.name, look.email, "500"),
        {
          type: "frame",
          id: `${id}-status`,
          name: "Status",
          width: 320,
          layout: "horizontal",
          gap: "$spacing/2",
          alignItems: "center",
          children: [
            ...(owner
              ? [
                  {
                    type: "ref",
                    id: `${id}-badge`,
                    name: "Role",
                    ref: "badge-secondary",
                    descendants: { "badge-secondary-label": { content: "Owner" } },
                  },
                ]
              : []),
            text(`${id}-detail`, "Detail", look.detail, 13, "400", "$color/muted-foreground", { lineHeight: LINE_13 }),
          ],
        },
        {
          type: "frame",
          id: `${id}-actions`,
          name: "Actions",
          width: 120,
          layout: "horizontal",
          justifyContent: "end",
          children: owner
            ? []
            : [
                {
                  type: "ref",
                  id: `${id}-remove`,
                  name: "Remove",
                  ref: "button-outline",
                  descendants: { "button-outline-label": { content: "Remove" } },
                },
              ],
        },
      ],
    },
  );
});

// A person of the workspace in the dialog that gives access. Has access is someone who already has it: checked and
// dimmed, so it can't be given twice; only people who joined the workspace are listed, not pending invites.
const optionLook = {
  Unchecked: { fill: "$color/background", stroke: "$color/input" },
  Checked: { fill: "$color/primary", glyph: "check" },
  "Has access": { fill: "$color/primary", glyph: "check", dim: true },
};

const personOptions = Object.entries(optionLook).map(([state, look]) => {
  const id = `person-option-${slug(state)}`;
  return component(
    id,
    "Collections",
    "Person option",
    { State: state },
    {
      width: 512,
      height: 52,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: [0, "$spacing/2"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        {
          type: "frame",
          id: `${id}-box`,
          name: "Checkbox",
          width: 16,
          height: 16,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/sm",
          fill: look.fill,
          ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
          ...(look.dim && { opacity: 0.5 }),
          children: look.glyph ? [icon(`${id}-check`, look.glyph, 12, "$color/primary-foreground")] : [],
        },
        { ...avatar(`${id}-avatar`), ...(look.dim && { opacity: 0.5 }) },
        {
          ...texts(id, "Elisa Rocha", "elisa@acme.com", "500"),
          ...(look.dim && { opacity: 0.5 }),
        },
        {
          ...text(`${id}-note`, "Note", "Has access", 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 }),
          enabled: look.dim === true,
        },
      ],
    },
  );
});

export const rows = [
  // #241: below everything else, so no component above moves.
  [...collectionRows],
  [...selectedItems, ...personOptions.slice(0, 1)],
  [...accessRows],
  personOptions.slice(1),
];

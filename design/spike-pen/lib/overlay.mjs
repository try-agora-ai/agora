import { component, icon, text } from "./nodes.mjs";

export const menuItems = [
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

// Overlay / Dialog as in Figma (380:23027) and docs/DESIGN.md: the body is a slot the screen replaces; an Alert has none.
export const dialogs = [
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

export const rows = [];

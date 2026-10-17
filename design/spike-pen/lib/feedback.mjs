import { component, icon, text } from "./nodes.mjs";

const noticeLook = {
  Info: { fill: "$color/accent", glyph: "info", color: "$color/accent-foreground", label: "$color/foreground" },
  Error: {
    stroke: "$color/destructive",
    glyph: "circle-alert",
    color: "$color/destructive",
    label: "$color/destructive",
  },
};

export const notices = Object.entries(noticeLook).map(([kind, look]) => {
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

export const connectionBanners = ["Inline", "Stacked"].flatMap((layout) =>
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

export const rows = [];

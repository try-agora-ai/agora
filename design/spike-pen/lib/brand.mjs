import { component, text } from "./nodes.mjs";

// #170: the brand of the Branding file (Figma TH3kCy5BjnK2YdBaEINRW1). The wordmark is the typographic logo
// "Agora / Logotipo" (17:48), ivory on the mineral background and ink on light; the scene is the approved painted
// landscape of "Agora / Cena 01 / Hero" (58:44), kept as a file of the repository because the CSP allows only the
// page's own origin.
const SCENE_IMAGE = "../../apps/web/src/assets/brand/agora-landscape.webp";

const wordmarkColor = { Ivory: "$color/sidebar-foreground", Ink: "$color/foreground" };

export const wordmarks = Object.entries(wordmarkColor).map(([color, fill]) => {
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

export const scenes = Object.entries(sceneSize).map(([layout, [width, height]]) => {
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

export const rows = [];

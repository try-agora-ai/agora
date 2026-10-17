import { cell, component, icon, text } from "./nodes.mjs";

// #138: Presence=Online puts a dot on the face of a person who has the Room open. There is no green token in the
// CSS, so the dot is the primary color, ringed with the background so it reads on any surface.
export const onlineAvatar = component(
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

export const avatars = ["Person", "Invite"].map((kind) => {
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

export const rowsOfPeople = ["Person", "Invite"].flatMap((kind) => ["Default", "Active"].map((s) => listRow(kind, s)));

export const agentAvatar = component(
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

export const rows = [];

import { cell, component, icon, LINE_12, text } from "./nodes.mjs";

export const composers = ["Empty", "Refused"].map((state) => {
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

// One person of the Room: the role is the secondary line, and the menu holds what the viewer may do to them.
// A row without actions turns the menu off; State=Active is the row whose menu is open. #299 (proposal, founder's
// acceptance pending): State=Suspended is a member who lost access to a Collection of the Room, dimmed and marked
// "Suspended"; an admin still has the menu, to remove them.
const memberRow = (state) => {
  const id = `member-row-${state.toLowerCase()}`;
  const suspended = state === "Suspended";
  const name = text(`${id}-name`, "Name", "Ana Souza", 14, "500", "$color/foreground");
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
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-person", ...(suspended && { opacity: 0.5 }) },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            suspended
              ? {
                  type: "frame",
                  id: `${id}-heading`,
                  name: "Heading",
                  layout: "horizontal",
                  gap: "$spacing/2",
                  alignItems: "center",
                  children: [
                    { ...name, opacity: 0.5 },
                    {
                      type: "ref",
                      id: `${id}-badge`,
                      name: "Badge",
                      ref: "badge-outline",
                      descendants: { "badge-outline-label": { content: "Suspended" } },
                    },
                  ],
                }
              : name,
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
};

export const memberRows = ["Default", "Active"].map(memberRow);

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

export const readOnlyBars = Object.entries(readOnlyLook).map(([state, look]) => {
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

// Manage → All rooms: one Room of the workspace, its admins and how many members; the badge marks the Rooms the
// viewer is a member of, and the screen turns it off on the others. The whole row opens the Room.
export const roomRows = ["Default", "Active"].map((state) => {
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
export const accessLogRow = component(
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

// #176 (proposal, founder's acceptance pending): Detail=Description of the #17 Agent row, with the catalogue
// description as the secondary line, the agent avatar and the Agent badge of the #111 bubble.
export const describedAgentRows = ["Default", "Active"].map((state) => {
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

// An agent in the Members panel, after Room / Member row: one line with the name and the Agent badge; the Archived
// badge turns on for an agent archived in Library. Only an admin has the menu, with "Remove from Room".
export const agentRows = ["Default", "Active"].map((state) => {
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
          ref: "avatar-agent",
          descendants: { "avatar-agent-initials": { content: "AT" } },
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

// The composer with the mention button: "@" opens the list, as typing "@" does.
export const mentionComposer = component(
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

export const composerStates = [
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

export const peopleGroups = ["Room", "Online"].flatMap((who) =>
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

// #242 (proposal, founder's acceptance pending): the Collections of a Room (design/242-room-collections/). The Room
// admin adds the Collections they have access to and removes them; everyone in the Room sees which ones agents
// search (#248).

const collectionTile = (id) => ({
  type: "frame",
  id,
  name: "Icon",
  width: 32,
  height: 32,
  layout: "horizontal",
  justifyContent: "center",
  alignItems: "center",
  cornerRadius: "$radius/md",
  fill: "$color/muted",
  children: [icon(`${id}-glyph`, "layers", 16, "$color/muted-foreground")],
});

const collectionTexts = (id, name, meta) => ({
  type: "frame",
  id: `${id}-texts`,
  name: "Texts",
  width: "fill_container",
  layout: "vertical",
  gap: "$spacing/0.5",
  children: [
    text(`${id}-name`, "Name", name, 14, "500", "$color/foreground", { lineHeight: 1.5 }),
    text(`${id}-meta`, "Meta", meta, 12, "400", "$color/muted-foreground", {
      textGrowth: "fixed-width",
      width: "fill_container",
      lineHeight: LINE_12,
    }),
  ],
});

// A Collection of the Room, in its Collections panel: where it comes from and who added it. Only a Room admin has
// Remove.
const linkedCollections = ["Admin", "Member"].map((view) => {
  const id = `linked-collection-${view.toLowerCase()}`;
  return component(
    id,
    "Room",
    "Linked collection",
    { View: view },
    {
      width: 312,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: ["$spacing/2", "$spacing/2"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        collectionTile(`${id}-tile`),
        collectionTexts(id, "Product docs", "Notion, Google Drive and Files · Added by Carla Dias"),
        ...(view === "Admin"
          ? [
              {
                type: "ref",
                id: `${id}-remove`,
                name: "Remove",
                ref: "button-ghost-icon",
                descendants: { "button-ghost-icon-glyph": { icon: "x", name: "Icon / Lucide / x" } },
              },
            ]
          : []),
      ],
    },
  );
});

// A Collection in the dialog that adds Collections to the Room: only those the admin has access to (#2). Linked is
// already in the Room: checked and dimmed, so it can't be added twice.
const optionLook = {
  Unchecked: { fill: "$color/background", stroke: "$color/input" },
  Checked: { fill: "$color/primary", glyph: "check" },
  Linked: { fill: "$color/primary", glyph: "check", dim: true },
};

const collectionOptions = Object.entries(optionLook).map(([state, look]) => {
  const id = `collection-option-${state.toLowerCase()}`;
  const dim = look.dim ? { opacity: 0.5 } : {};
  return component(
    id,
    "Room",
    "Collection option",
    { State: state },
    {
      width: 512,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: ["$spacing/2", "$spacing/2"],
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
          ...dim,
          children: look.glyph ? [icon(`${id}-check`, look.glyph, 12, "$color/primary-foreground")] : [],
        },
        { ...collectionTile(`${id}-tile`), ...dim },
        { ...collectionTexts(id, "Sales playbook", "From Google Drive and Files · 3 items"), ...dim },
        {
          ...text(`${id}-note`, "Note", "In this Room", 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 }),
          enabled: look.dim === true,
        },
      ],
    },
  );
});

// #299 (proposal, founder's acceptance pending): a person of the workspace in Add people (design/299-room-access/).
// Only who has access to every Collection of the Room can join it (#3, P1), so Missing access is dimmed, can't be
// checked, names the Collections the person lacks and offers Request access, which emails the Owners (P6);
// Requested is the same row once the email went out.
const candidateLook = {
  Unchecked: { fill: "$color/background", stroke: "$color/input" },
  Checked: { fill: "$color/primary", glyph: "check" },
  "Missing access": { fill: "$color/muted", stroke: "$color/input", dim: true, missing: true, action: "request" },
  Requested: { fill: "$color/muted", stroke: "$color/input", dim: true, missing: true, action: "requested" },
};

const candidateRows = Object.entries(candidateLook).map(([state, look]) => {
  const id = `candidate-row-${state.toLowerCase().replace(" ", "-")}`;
  const dim = look.dim ? { opacity: 0.5 } : {};
  return component(
    id,
    "Room",
    "Candidate row",
    { State: state },
    {
      width: 512,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: ["$spacing/2", "$spacing/2"],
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
          ...dim,
          children: look.glyph ? [icon(`${id}-check`, look.glyph, 12, "$color/primary-foreground")] : [],
        },
        { type: "ref", id: `${id}-avatar`, name: "Avatar", ref: "avatar-person", ...dim },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "Bruno Lima", 14, "500", "$color/foreground", { lineHeight: 1.5, ...dim }),
            text(`${id}-email`, "Email", "bruno@acme.com", 12, "400", "$color/muted-foreground", {
              lineHeight: LINE_12,
              ...dim,
            }),
            {
              type: "frame",
              id: `${id}-missing`,
              name: "Missing",
              layout: "horizontal",
              gap: "$spacing/1",
              alignItems: "center",
              enabled: look.missing === true,
              children: [
                icon(`${id}-missing-icon`, "lock", 12, "$color/muted-foreground"),
                text(
                  `${id}-missing-text`,
                  "Missing text",
                  "No access to Sales playbook",
                  12,
                  "400",
                  "$color/muted-foreground",
                  {
                    lineHeight: LINE_12,
                  },
                ),
              ],
            },
          ],
        },
        {
          type: "ref",
          id: `${id}-request`,
          name: "Request access",
          ref: "button-outline",
          enabled: look.action === "request",
          descendants: { "button-outline-label": { content: "Request access" } },
        },
        {
          type: "frame",
          id: `${id}-requested`,
          name: "Requested",
          layout: "horizontal",
          gap: "$spacing/1",
          alignItems: "center",
          enabled: look.action === "requested",
          children: [
            icon(`${id}-requested-icon`, "mail-check", 14, "$color/muted-foreground"),
            text(`${id}-requested-text`, "Requested text", "Requested", 12, "500", "$color/muted-foreground", {
              lineHeight: LINE_12,
            }),
          ],
        },
      ],
    },
  );
});

// #242 and #299: the rows of Room; the areas after it in build-lib.mjs move down, and nothing above them moves.
export const rows = [
  linkedCollections,
  collectionOptions,
  [memberRow("Suspended"), ...candidateRows.slice(0, 1)],
  candidateRows.slice(1),
];

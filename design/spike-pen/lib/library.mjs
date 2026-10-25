import { component, icon, LINE_12, LINE_13, text } from "./nodes.mjs";

// #240 (proposal, founder's acceptance pending): Library → Connections and Files (design/240-library-connections/).
// Only an Owner manages them (epic #2): Notion and Google Drive by the OAuth of one Owner, one credential for the
// whole workspace, and the files the Owners upload.

// The mark of each provider. A placeholder drawn with the tokens: the code uses the provider's own logo, named
// `Logo / Provider / <brand>` (docs/DESIGN.md, "Nomes"), which the library does not have yet.
const markLook = {
  Notion: { fill: "$color/foreground", letter: "N", color: "$color/background" },
  "Google Drive": { fill: "$color/accent", glyph: "triangle", color: "$color/accent-foreground" },
  Files: { fill: "$color/muted", glyph: "files", color: "$color/muted-foreground", stroke: "$color/border" },
};

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const providerMarks = Object.entries(markLook).map(([provider, look]) => {
  const id = `provider-mark-${slug(provider)}`;
  return component(
    id,
    "Library",
    "Provider mark",
    { Provider: provider },
    {
      width: 40,
      height: 40,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/md",
      fill: look.fill,
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        look.letter
          ? text(`${id}-glyph`, "Glyph", look.letter, 20, "700", look.color)
          : icon(`${id}-glyph`, look.glyph, 20, look.color),
      ],
    },
  );
});

const badge = (id, variant, label, glyph) => ({
  type: "ref",
  id,
  name: "State",
  ref: `badge-${variant}`,
  descendants: {
    [`badge-${variant}-label`]: { content: label },
    ...(glyph && { [`badge-${variant}-icon`]: { enabled: true, icon: glyph, name: `Icon / Lucide / ${glyph}` } }),
  },
});

const button = (id, variant, label, glyph) => ({
  type: "ref",
  id,
  name: "Action",
  ref: `button-${variant}`,
  descendants: {
    [`button-${variant}-label`]: { content: label },
    ...(glyph && {
      [`button-${variant}-leading`]: { enabled: true, icon: glyph, name: `Icon / Lucide / ${glyph}` },
    }),
  },
});

// One Connection in Library → Connections. "Connected by X on …" names the Owner who connected it and the account
// of the provider it reads with; Not connected says what the provider brings instead. The screen swaps the mark
// (`-mark`) for the provider's.
const connectionLook = {
  "Not connected": {
    meta: "Pages and databases, read with one account for the whole workspace.",
    action: ["outline", "Connect", "plug"],
  },
  Connecting: {
    meta: "Back from Notion. Finishing the connection…",
    badge: ["accent", "Connecting", "loader-circle"],
    detail: "Checking the access",
    action: ["default-loading", "Connecting…"],
  },
  Syncing: {
    badge: ["accent", "Syncing", "refresh-cw"],
    detail: "812 documents so far",
    action: ["outline", "Manage"],
  },
  Synced: { badge: ["secondary", "Synced"], detail: "1,284 documents · 5 min ago", action: ["outline", "Manage"] },
  "Sync error": {
    badge: ["destructive", "Sync error", "circle-alert"],
    detail: "Last tried today at 9:42 AM",
    action: ["outline", "Manage"],
  },
  "Needs reconnecting": {
    badge: ["destructive", "Needs reconnecting", "unplug"],
    detail: "Since Oct 16 · nothing new syncs",
    action: ["default", "Reconnect", "refresh-cw"],
  },
};

const connectionRows = Object.entries(connectionLook).map(([state, look]) => {
  const id = `connection-row-${slug(state)}`;
  const [variant, label, glyph] = look.action;
  return component(
    id,
    "Library",
    "Connection row",
    { State: state },
    {
      width: 1080,
      height: 72,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: [0, "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        { type: "ref", id: `${id}-mark`, name: "Mark", ref: "provider-mark-notion" },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "Notion", 14, "600", "$color/foreground", { lineHeight: 1.5 }),
            text(
              `${id}-meta`,
              "Meta",
              look.meta ?? "Connected by Ana Lima on Oct 3, 2026 · agora-admin@acme.com",
              13,
              "400",
              "$color/muted-foreground",
              { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_13 },
            ),
          ],
        },
        {
          type: "frame",
          id: `${id}-status`,
          name: "Status",
          width: 280,
          layout: "vertical",
          gap: "$spacing/1",
          enabled: look.badge !== undefined,
          children: look.badge
            ? [
                badge(`${id}-badge`, ...look.badge),
                text(`${id}-detail`, "Detail", look.detail, 12, "400", "$color/muted-foreground", {
                  lineHeight: LINE_12,
                }),
              ]
            : [],
        },
        {
          type: "frame",
          id: `${id}-actions`,
          name: "Actions",
          width: 136,
          layout: "horizontal",
          justifyContent: "end",
          children: [button(`${id}-action`, variant, label, glyph)],
        },
      ],
    },
  );
});

// A checkbox of the tree that chooses what a Connection syncs: a page or a database in Notion, a folder or a shared
// drive in Google Drive. Choosing one syncs everything under it, also what is created there later, so Mixed is a
// parent with only some of its children chosen. The screen sets the indent, the chevron (`-chevron`, off for a leaf)
// and the icon of the kind (`-icon`).
const checkLook = {
  Checked: { fill: "$color/primary", glyph: "check" },
  Unchecked: { fill: "$color/background", stroke: "$color/input" },
  Mixed: { fill: "$color/primary", glyph: "minus" },
};

const syncOptions = Object.entries(checkLook).map(([state, look]) => {
  const id = `sync-option-${state.toLowerCase()}`;
  return component(
    id,
    "Library",
    "Sync option",
    { State: state },
    {
      width: 512,
      height: 36,
      layout: "horizontal",
      gap: "$spacing/2",
      padding: [0, "$spacing/2"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        icon(`${id}-chevron`, "chevron-right", 16, "$color/muted-foreground"),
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
          children: look.glyph ? [icon(`${id}-check`, look.glyph, 12, "$color/primary-foreground")] : [],
        },
        icon(`${id}-icon`, "file-text", 16, "$color/muted-foreground"),
        text(`${id}-name`, "Name", "Product wiki", 14, "400", "$color/foreground", {
          textGrowth: "fixed-width",
          width: "fill_container",
          lineHeight: 1.5,
        }),
        text(`${id}-kind`, "Kind", "Page", 12, "400", "$color/muted-foreground", { lineHeight: LINE_12 }),
      ],
    },
  );
});

// A document: a file uploaded to Files, or a document of a Connection that was cut at the text limit or skipped.
// The limits are the epic's (#2): up to 50 MB a file, about 2 MB of extracted text a document, and what is over the
// limit is cut, which the status says.
const documentLook = {
  Uploading: { badge: ["accent", "Uploading", "loader-circle"], detail: "42% of 18.4 MB", progress: true },
  Queued: { badge: ["outline", "Queued"], detail: "Waiting to be indexed" },
  Indexed: { badge: ["secondary", "Indexed"], detail: "Searchable" },
  Cut: {
    badge: ["outline", "Indexed · cut", "scissors"],
    detail: "Over the text limit: only the first 2 MB of text is searchable.",
  },
  Skipped: { badge: ["outline", "Skipped"], detail: "Images aren't supported." },
  Failed: {
    badge: ["destructive", "Failed", "circle-alert"],
    detail: "No text found. Scanned PDFs aren't supported.",
  },
};

const documentRows = Object.entries(documentLook).map(([state, look]) => {
  const id = `document-row-${state.toLowerCase()}`;
  return component(
    id,
    "Library",
    "Document row",
    { State: state },
    {
      width: 1080,
      height: 60,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: [0, "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        {
          type: "frame",
          id: `${id}-tile`,
          name: "Type",
          width: 32,
          height: 32,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/md",
          fill: "$color/muted",
          children: [icon(`${id}-icon`, "file-text", 16, "$color/muted-foreground")],
        },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "q3-board-deck.pdf", 14, "500", "$color/foreground", { lineHeight: 1.5 }),
            text(`${id}-meta`, "Meta", "18.4 MB · Uploaded by Ana Lima today", 12, "400", "$color/muted-foreground", {
              lineHeight: LINE_12,
            }),
          ],
        },
        {
          type: "frame",
          id: `${id}-status`,
          name: "Status",
          width: 360,
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            badge(`${id}-badge`, ...look.badge),
            ...(look.progress
              ? [
                  {
                    type: "frame",
                    id: `${id}-track`,
                    name: "Progress",
                    width: 200,
                    height: 4,
                    layout: "horizontal",
                    cornerRadius: "$radius/full",
                    fill: "$color/muted",
                    children: [
                      {
                        type: "frame",
                        id: `${id}-bar`,
                        name: "Done",
                        width: 84,
                        height: 4,
                        cornerRadius: "$radius/full",
                        fill: "$color/primary",
                      },
                    ],
                  },
                ]
              : []),
            text(
              `${id}-detail`,
              "Detail",
              look.detail,
              12,
              "400",
              state === "Failed" ? "$color/destructive" : "$color/muted-foreground",
              { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_12 },
            ),
          ],
        },
      ],
    },
  );
});

// Where files are dropped or picked in Files. Dragging is the zone while files are held over the page; the hint
// says the types and the size limit before anything is sent.
const dropLook = {
  Default: {
    fill: "$color/muted",
    stroke: "$color/border",
    title: "Drag files here, or upload them",
    glyph: "upload",
  },
  Dragging: { fill: "$color/accent", stroke: "$color/ring", title: "Drop to upload 3 files", glyph: "file-up" },
};

const dropZones = Object.entries(dropLook).map(([state, look]) => {
  const id = `drop-zone-${state.toLowerCase()}`;
  const dragging = state === "Dragging";
  return component(
    id,
    "Library",
    "Drop zone",
    { State: state },
    {
      width: 1080,
      height: 176,
      layout: "vertical",
      gap: "$spacing/3",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/lg",
      fill: look.fill,
      stroke: look.stroke,
      strokeWidth: dragging ? 2 : 1,
      children: [
        icon(`${id}-icon`, look.glyph, 24, dragging ? "$color/accent-foreground" : "$color/muted-foreground"),
        text(`${id}-title`, "Title", look.title, 14, "600", "$color/foreground", { lineHeight: 1.5 }),
        text(
          `${id}-hint`,
          "Hint",
          "PDF, DOCX, PPTX, TXT, MD or CSV, up to 50 MB each.",
          13,
          "400",
          "$color/muted-foreground",
          { lineHeight: LINE_13 },
        ),
        { ...button(`${id}-upload`, "outline", "Upload files", "upload"), enabled: !dragging },
      ],
    },
  );
});

// The state of one Connection on its page: how the last sync went, and the counts the epic asks for (synced, cut at
// the text limit, skipped for their type or size). What was synced stays searchable in every state.
const summaryLook = {
  Syncing: {
    badge: ["accent", "Syncing", "refresh-cw"],
    line: "Started today at 9:40 AM. The counts grow as documents are read.",
    counts: ["812", "1", "4"],
  },
  Synced: { badge: ["secondary", "Synced"], line: "Last synced 5 min ago.", counts: ["1,284", "3", "12"] },
  "Sync error": {
    badge: ["destructive", "Sync error", "circle-alert"],
    line: "Last synced yesterday at 6:10 PM.",
    counts: ["1,284", "3", "12"],
  },
  "Needs reconnecting": {
    badge: ["destructive", "Needs reconnecting", "unplug"],
    line: "Last synced Oct 16 at 11:02 AM.",
    counts: ["1,284", "3", "12"],
  },
};

const COUNT_LABELS = [
  ["synced", "documents synced"],
  ["cut", "cut at the text limit"],
  ["skipped", "skipped for their type or size"],
];

const syncSummaries = Object.entries(summaryLook).map(([state, look]) => {
  const id = `sync-summary-${slug(state)}`;
  return component(
    id,
    "Library",
    "Sync summary",
    { State: state },
    {
      width: 1080,
      layout: "vertical",
      gap: "$spacing/4",
      padding: "$spacing/5",
      cornerRadius: "$radius/lg",
      stroke: "$color/border",
      strokeWidth: 1,
      children: [
        {
          type: "frame",
          id: `${id}-head`,
          name: "Head",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/3",
          alignItems: "center",
          children: [
            badge(`${id}-badge`, ...look.badge),
            text(`${id}-line`, "Line", look.line, 13, "400", "$color/muted-foreground", { lineHeight: LINE_13 }),
          ],
        },
        {
          type: "frame",
          id: `${id}-counts`,
          name: "Counts",
          width: "fill_container",
          layout: "horizontal",
          gap: "$spacing/4",
          children: COUNT_LABELS.map(([key, label], i) => ({
            type: "frame",
            id: `${id}-${key}`,
            name: label,
            width: "fill_container",
            layout: "vertical",
            gap: "$spacing/0.5",
            children: [
              text(`${id}-${key}-value`, "Value", look.counts[i], 26, "600", "$color/foreground", {
                lineHeight: 1.1,
              }),
              text(`${id}-${key}-label`, "Label", label, 13, "400", "$color/muted-foreground", {
                lineHeight: LINE_13,
              }),
            ],
          })),
        },
      ],
    },
  );
});

// #379 (proposal, founder's acceptance pending): Library → Tools (design/379-tools/). An Owner connects a remote MCP
// server with the token of a shared account (epic #4, P5), gives it an audience (P6) and says which operations only
// read (P7); whoever edits an agent picks its Tools (P8).

// Linear comes ready, and any other remote MCP server joins by its address. Placeholders, as the marks above.
const toolMarkLook = {
  Linear: { fill: "$color/primary", letter: "L", color: "$color/primary-foreground" },
  "MCP server": { fill: "$color/muted", glyph: "server", color: "$color/muted-foreground", stroke: "$color/border" },
};

const toolMarks = Object.entries(toolMarkLook).map(([provider, look]) => {
  const id = `provider-mark-${slug(provider)}`;
  return component(
    id,
    "Library",
    "Provider mark",
    { Provider: provider },
    {
      width: 40,
      height: 40,
      layout: "horizontal",
      justifyContent: "center",
      alignItems: "center",
      cornerRadius: "$radius/md",
      fill: look.fill,
      ...(look.stroke && { stroke: look.stroke, strokeWidth: 1 }),
      children: [
        look.letter
          ? text(`${id}-glyph`, "Glyph", look.letter, 20, "700", look.color)
          : icon(`${id}-glyph`, look.glyph, 20, look.color),
      ],
    },
  );
});

// One Tool in Library → Tools: who connected it, when and with which account (never the token), its audience (the
// workspace or one Collection, `-audience-icon` and `-audience-text`), how many operations only read, and its state.
// The screen swaps the mark (`-mark`) for the server's.
const toolLook = {
  Active: {
    badge: ["secondary", "Active"],
    detail: "12 operations · 5 Read",
    action: ["outline", "Manage"],
  },
  "Needs reconnecting": {
    badge: ["destructive", "Needs reconnecting", "unplug"],
    detail: "Since Oct 24 · agents can't use it",
    action: ["default", "Replace token", "key-round"],
  },
};

const toolRows = Object.entries(toolLook).map(([state, look]) => {
  const id = `tool-row-${slug(state)}`;
  const [variant, label, glyph] = look.action;
  return component(
    id,
    "Library",
    "Tool row",
    { State: state },
    {
      width: 1080,
      height: 72,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: [0, "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        { type: "ref", id: `${id}-mark`, name: "Mark", ref: "provider-mark-linear" },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "Linear", 14, "600", "$color/foreground", { lineHeight: 1.5 }),
            text(
              `${id}-meta`,
              "Meta",
              "Connected by Ana Lima on Oct 25, 2026 · agora-bot@acme.com",
              13,
              "400",
              "$color/muted-foreground",
              { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_13 },
            ),
          ],
        },
        {
          type: "frame",
          id: `${id}-audience`,
          name: "Audience",
          width: 144,
          layout: "horizontal",
          gap: "$spacing/2",
          alignItems: "center",
          children: [
            icon(`${id}-audience-icon`, "layers", 16, "$color/muted-foreground"),
            text(`${id}-audience-text`, "Text", "Product docs", 13, "400", "$color/foreground", {
              textGrowth: "fixed-width",
              width: "fill_container",
              lineHeight: LINE_13,
            }),
          ],
        },
        {
          type: "frame",
          id: `${id}-status`,
          name: "Status",
          width: 184,
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            badge(`${id}-badge`, ...look.badge),
            text(`${id}-detail`, "Detail", look.detail, 12, "400", "$color/muted-foreground", {
              lineHeight: LINE_12,
            }),
          ],
        },
        {
          type: "frame",
          id: `${id}-actions`,
          name: "Actions",
          width: 144,
          layout: "horizontal",
          justifyContent: "end",
          children: [button(`${id}-action`, variant, label, glyph)],
        },
      ],
    },
  );
});

// The server of a new Tool: Linear, ready with its name, mark and address, or any other remote MCP server. A radio
// card; the screen swaps the mark (`-mark`) and the texts.
const serverOptions = ["Selected", "Default"].map((state) => {
  const id = `server-option-${state.toLowerCase()}`;
  const selected = state === "Selected";
  return component(
    id,
    "Library",
    "Server option",
    { State: state },
    {
      width: 512,
      height: 56,
      layout: "horizontal",
      gap: "$spacing/3",
      padding: [0, "$spacing/3"],
      alignItems: "center",
      cornerRadius: "$radius/lg",
      fill: selected ? "$color/accent" : "$color/background",
      stroke: selected ? "$color/ring" : "$color/border",
      strokeWidth: selected ? 2 : 1,
      children: [
        {
          type: "frame",
          id: `${id}-radio`,
          name: "Radio",
          width: 16,
          height: 16,
          layout: "horizontal",
          justifyContent: "center",
          alignItems: "center",
          cornerRadius: "$radius/full",
          fill: "$color/background",
          stroke: selected ? "$color/primary" : "$color/input",
          strokeWidth: 1,
          children: selected
            ? [
                {
                  type: "frame",
                  id: `${id}-dot`,
                  name: "Dot",
                  width: 8,
                  height: 8,
                  cornerRadius: "$radius/full",
                  fill: "$color/primary",
                },
              ]
            : [],
        },
        { type: "ref", id: `${id}-mark`, name: "Mark", ref: "provider-mark-linear" },
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/0.5",
          children: [
            text(`${id}-name`, "Name", "Linear", 14, "500", "$color/foreground", { lineHeight: 1.5 }),
            text(`${id}-detail`, "Detail", "https://mcp.linear.app/mcp", 12, "400", "$color/muted-foreground", {
              textGrowth: "fixed-width",
              width: "fill_container",
              lineHeight: LINE_12,
            }),
          ],
        },
      ],
    },
  );
});

// One operation the server offers. Every one starts as Needs approval, because what a server says about its own tools
// can't be trusted (P7): someone in the Room approves each call. Only an Owner marks one as Read. The server's
// read-only hint (`-hint`) is a suggestion beside the choice, never the choice; `-new` marks one that came with the
// last "Update list". Both are off by default.
const operationRows = ["Needs approval", "Read"].map((access) => {
  const id = `operation-row-${slug(access)}`;
  const choice = (label) => {
    const on = label === access;
    const tab = on ? "tab-active" : "tab-default";
    return {
      type: "ref",
      id: `${id}-${slug(label)}`,
      name: label,
      ref: tab,
      descendants: { [`${tab}-label`]: { content: label } },
    };
  };
  return component(
    id,
    "Library",
    "Operation row",
    { Access: access },
    {
      width: 1080,
      layout: "horizontal",
      gap: "$spacing/4",
      padding: ["$spacing/3", "$spacing/4"],
      alignItems: "center",
      cornerRadius: "$radius/md",
      children: [
        {
          type: "frame",
          id: `${id}-texts`,
          name: "Texts",
          width: "fill_container",
          layout: "vertical",
          gap: "$spacing/1",
          children: [
            {
              type: "frame",
              id: `${id}-head`,
              name: "Head",
              width: "fill_container",
              layout: "horizontal",
              gap: "$spacing/2",
              alignItems: "center",
              children: [
                text(`${id}-name`, "Name", "create_issue", 14, "500", "$color/foreground", { lineHeight: 1.5 }),
                { ...badge(`${id}-new`, "accent", "New"), name: "New", enabled: false },
                { ...badge(`${id}-hint`, "outline", "Server: read-only", "info"), name: "Hint", enabled: false },
              ],
            },
            text(
              `${id}-description`,
              "Description",
              "Create a new issue in a team.",
              13,
              "400",
              "$color/muted-foreground",
              { textGrowth: "fixed-width", width: "fill_container", lineHeight: LINE_13 },
            ),
          ],
        },
        {
          type: "frame",
          id: `${id}-choice`,
          name: "Access",
          layout: "horizontal",
          gap: "$spacing/1",
          padding: "$spacing/1",
          cornerRadius: "$radius/lg",
          fill: "$color/muted",
          children: [choice("Read"), choice("Needs approval")],
        },
      ],
    },
  );
});

// A Tool of the workspace in the agent editor. Picking it gives the agent nothing by itself: each Room allows only the
// Tools whose audience is the workspace or one of its Collections (P8). `-meta` says the audience; the screen swaps the
// mark (`-mark`).
const toolOptions = Object.entries(checkLook)
  .filter(([state]) => state !== "Mixed")
  .map(([state, look]) => {
    const id = `tool-option-${state.toLowerCase()}`;
    return component(
      id,
      "Library",
      "Tool option",
      { State: state },
      {
        width: 512,
        height: 56,
        layout: "horizontal",
        gap: "$spacing/3",
        padding: [0, "$spacing/3"],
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
            children: look.glyph ? [icon(`${id}-check`, look.glyph, 12, "$color/primary-foreground")] : [],
          },
          { type: "ref", id: `${id}-mark`, name: "Mark", ref: "provider-mark-linear", width: 32, height: 32 },
          {
            type: "frame",
            id: `${id}-texts`,
            name: "Texts",
            width: "fill_container",
            layout: "vertical",
            gap: "$spacing/0.5",
            children: [
              text(`${id}-name`, "Name", "Linear", 14, "500", "$color/foreground", { lineHeight: 1.5 }),
              text(`${id}-meta`, "Meta", "Audience: Product docs", 12, "400", "$color/muted-foreground", {
                textGrowth: "fixed-width",
                width: "fill_container",
                lineHeight: LINE_12,
              }),
            ],
          },
        ],
      },
    );
  });

export const rows = [
  // #240: below everything else, so no component above moves.
  [...providerMarks, ...syncOptions],
  connectionRows.slice(0, 3),
  connectionRows.slice(3),
  documentRows.slice(0, 3),
  documentRows.slice(3),
  dropZones,
  syncSummaries.slice(0, 2),
  syncSummaries.slice(2),
  // #379: below the components of #240.
  [...toolMarks, ...serverOptions, ...toolOptions],
  toolRows,
  operationRows,
];

// Spike #130: writes agora.lib.pen straight as JSON, without the pen.dev app.
// ADR-0028: the values of the tokens are written here, named as in docs/DESIGN.md ("Variáveis"); apps/web/src/index.css
// copies them, and `bun run check:tokens` reports any difference.
// Variants live in `metadata`, as the Zoppy design system does: pen.dev has no native variant sets.
// #228: the builders live in lib/, one module per area of the component names (`Navigation / Item` is in
// lib/navigation.mjs) and shared nodes in lib/nodes.mjs; this file keeps the tokens, the canvas and the write.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentBadges,
  agentCatalogRows,
  agentProfiles,
  rows as agentsFamily,
  mentionOptions,
  runRow,
} from "./lib/agents.mjs";
import { rows as brandFamily, scenes, wordmarks } from "./lib/brand.mjs";
import { rows as collectionsFamily } from "./lib/collections.mjs";
import { agentBadge, badges, buttons, chips, rows as controlsFamily, fields, selects, tabs } from "./lib/controls.mjs";
import {
  agentBubble,
  agentLines,
  bubbles,
  rows as conversationFamily,
  daySeparators,
  mentionListStates,
  mentionLists,
  mentions,
  replyQuote,
  runSteps,
  stepPulse,
  systemLines,
  typingLines,
  workingDots,
  workingLines,
} from "./lib/conversation.mjs";
import { connectionBanners, rows as feedbackFamily, notices } from "./lib/feedback.mjs";
import { rows as libraryFamily } from "./lib/library.mjs";
import { rows as navigationFamily, profileButtons, roomItems, skipLink } from "./lib/navigation.mjs";
import { dialogs, menuItems, rows as overlayFamily } from "./lib/overlay.mjs";
import { agentAvatar, avatars, onlineAvatar, rows as peopleFamily, rowsOfPeople } from "./lib/people.mjs";
import {
  accessLogRow,
  agentRows,
  composerStates,
  composers,
  describedAgentRows,
  memberRows,
  mentionComposer,
  peopleGroups,
  readOnlyBars,
  rows as roomFamily,
  roomRows,
} from "./lib/room.mjs";
import { activityHeader, panelHeader, queueItems, queues, rows as workFamily, workHeaders } from "./lib/work.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const colors = {
  background: "#ffffff",
  foreground: "#252b28",
  card: "#ffffff",
  "card-foreground": "#252b28",
  popover: "#ffffff",
  "popover-foreground": "#252b28",
  primary: "#245cff",
  "primary-foreground": "#ffffff",
  secondary: "#dcdad2",
  "secondary-foreground": "#252b28",
  muted: "#f7f7f4",
  "muted-foreground": "#5f6861",
  accent: "#edf2ff",
  "accent-foreground": "#245cff",
  border: "#dedfd8",
  input: "#dedfd8",
  ring: "#245cff",
  destructive: "#b42318",
  sidebar: "#202522",
  "sidebar-foreground": "#f3eee4",
  "sidebar-primary": "#245cff",
  "sidebar-primary-foreground": "#ffffff",
  "sidebar-accent": "#2d3430",
  "sidebar-accent-foreground": "#f3eee4",
  "sidebar-border": "#424b45",
  "sidebar-ring": "#8ca9ff",
  "sidebar-muted-foreground": "#a3aaa5",
  "sidebar-approval": "#f0b429",
  "sidebar-mention": "#8ca9ff",
  "sidebar-working": "#7fcf9f",
  // #716: the destructive on the sidebar's warm surface, 5.5:1 on --sidebar (WCAG AA).
  "sidebar-destructive": "#f97066",
  "message-own": "#dcdad2",
  "agent-tint": "#edf2ff",
  // #728: an agent's mention in a message, apart from a person's (accent); the text is 5.6:1 on it (WCAG AA).
  "agent-mention": "#e4efe7",
  "agent-mention-foreground": "#1d6a3e",
  "action-hover": "#1d4bd1",
};

const variables = {};
for (const [name, value] of Object.entries(colors)) variables[`color/${name}`] = { type: "color", value };

// --radius in px (0.75rem) and the shadcn multipliers of the @theme block of index.css.
const radius = 12;
const radii = { sm: 0.6, md: 0.8, lg: 1, xl: 1.4, "2xl": 1.8 };
for (const [size, factor] of Object.entries(radii)) {
  variables[`radius/${size}`] = { type: "number", value: Math.round(radius * factor * 10) / 10 };
}
variables["radius/full"] = { type: "number", value: 9999 };
variables["radius/composer"] = { type: "number", value: 18 };

// Tailwind spacing scale: step 1 = 4px (docs/DESIGN.md).
for (const step of [0.5, 1, 1.5, 2, 3, 4, 4.5, 5, 6, 7, 8, 10, 12, 16]) {
  variables[`spacing/${step}`] = { type: "number", value: step * 4 };
}
variables["font/sans"] = { type: "string", value: "DM Sans" };
// #170: the Branding file sets the wordmark and the brand titles in Instrument Serif (Figma 17:42).
variables["font/serif"] = { type: "string", value: "Instrument Serif" };
// #225: the type scale the web uses (docs/DESIGN.md, "Escala tipográfica"). A size Tailwind has keeps its name
// (`text/xs`); the others are named by their px. Line heights are ratios, as `lineHeight`: Tailwind's `normal` and
// the brand's own; the 20 px line of 13 px text is `leading-5`, from the spacing scale.
// #481: `lg`, 18 px, the heading of a Room and of a page of the Library, as the prototype's Room header.
const sizes = { 11: 11, xs: 12, 13: 13, sm: 14, base: 16, lg: 18, 26: 26, 38: 38, 40: 40, 44: 44, "5xl": 48, 56: 56 };
for (const [step, px] of Object.entries(sizes)) variables[`text/${step}`] = { type: "number", value: px };
const lineHeights = { normal: 1.5, display: 1.1, wordmark: 1.02, tagline: 1.45 };
for (const [step, ratio] of Object.entries(lineHeights))
  variables[`leading/${step}`] = { type: "number", value: ratio };

// #179: pen.dev takes opacity only in the hex, so the Tailwind `ring/50` is a variable derived from `ring`
// (docs/DESIGN.md).
variables["color/ring-50"] = { type: "color", value: `${colors.ring}80` };
// #89: the Tailwind `sidebar-foreground/64` of "No Rooms yet" is a variable derived from the token (docs/DESIGN.md).
variables["color/sidebar-foreground-64"] = { type: "color", value: `${colors["sidebar-foreground"]}a3` };

// Lay the components out in rows so the library is readable on the canvas.
// #228: the canvas when the generator was split. A new component goes in the `rows` of the module of its area, which
// come below it in the order of `families`, so no component of this canvas moves.
const canvas = [
  buttons,
  [...badges, ...avatars, onlineAvatar, ...chips],
  rowsOfPeople.slice(0, 2),
  rowsOfPeople.slice(2),
  menuItems,
  [...fields, ...notices, ...connectionBanners.slice(0, 4)],
  dialogs.slice(0, 6),
  dialogs.slice(6),
  bubbles,
  composers,
  [panelHeader, ...memberRows],
  systemLines.slice(0, 3),
  [...systemLines.slice(3), ...typingLines],
  connectionBanners.slice(4),
  [...agentBadges, ...agentRows, ...roomItems],
  mentionOptions,
  [...mentionLists],
  [...mentions, mentionComposer],
  agentLines,
  readOnlyBars.slice(0, 2),
  [readOnlyBars[2], ...tabs, ...selects],
  roomRows,
  [accessLogRow],
  // The Side scene and the Agent profile are taller than the 400 of a row.
  [...wordmarks, ...scenes, ...agentCatalogRows, ...agentProfiles],
  [],
  [],
  // #176: the queue is taller than a row, so it gets two.
  [agentAvatar, workingDots, stepPulse, ...runSteps, replyQuote, agentBadge, agentBubble],
  workingLines.slice(0, 5),
  workingLines.slice(5),
  queueItems.slice(0, 3),
  queueItems.slice(3),
  queues,
  [],
  [activityHeader, ...describedAgentRows],
  [skipLink, ...profileButtons],
  [runRow],
  workHeaders.slice(0, 3),
  workHeaders.slice(3),
  peopleGroups,
  daySeparators,
  // #93: below everything else, so no component above moves.
  composerStates.slice(0, 2),
  composerStates.slice(2),
  mentionListStates.slice(0, 2),
  mentionListStates.slice(2),
];
const families = [
  navigationFamily,
  controlsFamily,
  peopleFamily,
  overlayFamily,
  feedbackFamily,
  conversationFamily,
  roomFamily,
  workFamily,
  agentsFamily,
  brandFamily,
  libraryFamily,
  collectionsFamily,
];
const rows = [...canvas, ...families.flat()];
let y = 0;
for (const row of rows) {
  let x = 0;
  for (const node of row) {
    Object.assign(node, { x, y });
    x += (typeof node.width === "number" ? node.width : 600) + 80;
  }
  y += 400;
}

const doc = { version: "2.21", variables, children: rows.flat() };
writeFileSync(join(here, "agora.lib.pen"), `${JSON.stringify(doc, null, 2)}\n`);
process.stdout.write(`agora.lib.pen: ${Object.keys(variables).length} variables, ${doc.children.length} components\n`);

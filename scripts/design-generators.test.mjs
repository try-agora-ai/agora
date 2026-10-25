import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const design = join(dirname(fileURLToPath(import.meta.url)), "../design");

// Every target of every design/*/build.mjs that exports PNGs (90-header's `header` only saves the .pen).
const TARGETS = {
  "121-reconnect": ["room", "areas", "states", "components"],
  "123-members": ["members", "invite-dialog", "sign-in", "accept-invite", "emails", "components"],
  "17-agents": ["members-agents", "add-agent", "mentions", "components"],
  "170-sign-in-brand": ["sign-in", "first-access", "components"],
  "176-agent-working": ["agent-working", "sets", "proposals", "components"],
  "178-agents-library": ["catalog", "profile", "form", "components"],
  "179-skip-link": ["room", "components"],
  "180-profile-menu": ["sidebar", "components"],
  "21-owner-rooms": ["room-read-only", "all-rooms", "components"],
  "22-runs": ["runs", "components"],
  "240-library-connections": ["connections", "status", "files", "components"],
  "241-library-collections": ["collections", "editor", "access", "components"],
  "242-room-collections": ["collections", "citations", "components"],
  "299-room-access": ["access", "collections", "suspension", "components"],
  "300-gate-audit": ["runs", "detail", "components"],
  "381-several-agents": ["labels", "lines", "composer", "components"],
  "90-header": ["components"],
  "91-room-list": ["screen", "components"],
  "92-day-separator": ["screen", "components"],
  "93-composer": ["screens", "components"],
  "95-people-group": ["empty-room", "components"],
  "members-panel": ["members-panel", "conversation", "components"],
};

// Stands in for pen.dev: exits 0 but leaves out the last of the PNGs asked for (review 1 of #224 had 1 of 10).
// A drawn screen file gets the children of its versioned copy (in FAKE_PEN_SOURCE), so the ids are real ones.
const FAKE_PEN = `#!/usr/bin/env node
const { copyFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const args = process.argv.slice(2);
const input = args[args.indexOf("-i") + 1];
const output = args[args.indexOf("-o") + 1];
const versioned = join(process.env.FAKE_PEN_SOURCE, basename(output));
if (input === output && existsSync(versioned)) copyFileSync(versioned, output);
else if (input !== output) copyFileSync(input, output);
const doc = JSON.parse(readFileSync(output, "utf8"));
for (const line of readFileSync(0, "utf8").split("\\n")) {
  if (!line.startsWith("execute(")) continue;
  const code = JSON.parse(line.slice("execute(".length, -1)).input;
  const exp = code.match(/Export\\((\\w+|\\[[^\\]]*\\]),"png",("(?:[^"\\\\]|\\\\.)*")/);
  if (!exp) continue;
  const ids = exp[1].startsWith("[") ? JSON.parse(exp[1]) : doc.children.map((n) => n.id);
  for (const id of ids.slice(0, -1)) writeFileSync(join(JSON.parse(exp[2]), id + ".png"), "partial export");
}
`;

const files = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [
        relative(dir, join(entry.parentPath, entry.name)),
        readFileSync(join(entry.parentPath, entry.name), "base64"),
      ]),
  );

const cases = Object.entries(TARGETS).flatMap(([generator, targets]) => targets.map((target) => [generator, target]));

for (const [generator, target] of cases) {
  // fails if: a generator moves the PNGs pen.dev did export when some it asked for are missing (#224, review 1)
  test(`${generator} ${target}: an export missing PNGs leaves the versioned PNGs as they were`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "design-generator-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pen"), FAKE_PEN);
    chmodSync(join(bin, "pen"), 0o755);
    cpSync(join(design, generator), join(root, "design", generator), { recursive: true });
    cpSync(join(design, "move-pngs.mjs"), join(root, "design/move-pngs.mjs"));
    cpSync(join(design, "spike-pen/agora.lib.pen"), join(root, "design/spike-pen/agora.lib.pen"));
    const png = join(root, "design", generator, "png");
    const before = files(png);

    const run = spawnSync(process.execPath, [join(root, "design", generator, "build.mjs"), target], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_PEN_SOURCE: join(design, generator) },
    });

    assert.notEqual(run.status, 0, run.stdout);
    assert.deepEqual(files(png), before);
  });
}

// Stands in for pen.dev and keeps only the commands it was sent, so a test can read what a screen draws.
const RECORDING_PEN = `#!/usr/bin/env node
require("node:fs").writeFileSync(process.env.PEN_COMMANDS, require("node:fs").readFileSync(0, "utf8"));
process.exit(1);
`;

// fails if: no screen of a Connection's page lists a document skipped for its size, a state #240 asks for (review 1 of #263)
test("240-library-connections status: a Connection's page shows a document skipped for its size", (t) => {
  const root = mkdtempSync(join(tmpdir(), "design-generator-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pen"), RECORDING_PEN);
  chmodSync(join(bin, "pen"), 0o755);
  cpSync(join(design, "240-library-connections"), join(root, "design/240-library-connections"), { recursive: true });
  cpSync(join(design, "move-pngs.mjs"), join(root, "design/move-pngs.mjs"));
  const commands = join(root, "commands.txt");

  spawnSync(process.execPath, [join(root, "design/240-library-connections/build.mjs"), "status"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PEN_COMMANDS: commands },
  });

  const screens = readFileSync(commands, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("execute("))
    .map((line) => JSON.parse(line.slice("execute(".length, -1)))
    .filter(({ input }) => input.includes("Over 50 MB, the limit for a file."))
    .map(({ description }) => description);
  assert.notDeepEqual(screens, []);
});

// Stands in for pen.dev and runs the execute commands it was sent against an in-memory document, with Insert and
// Replace writing nodes as pen.dev writes them in a .pen (children; a replaced child under the instance's
// descendants). A test then reads the nodes a screen draws, not the text of the commands (review 1 of #267).
const DRAWING_PEN = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const args = process.argv.slice(2);
const output = args[args.indexOf("-o") + 1];
const doc = { children: [] };
const byId = new Map([["document", doc]]);
let next = 0;
const withIds = (node) => {
  const id = "n" + next++;
  byId.set(id, node);
  for (const child of node.children || []) withIds(child);
  return Object.assign(node, { id });
};
const Insert = (parent, data) => {
  const node = withIds(structuredClone(data));
  const into = byId.get(parent);
  (into.children = into.children || []).push(node);
  return node.id;
};
const Replace = (path, data) => {
  const [id, child] = path.split("/");
  const instance = byId.get(id);
  instance.descendants = { ...instance.descendants, [child]: withIds(structuredClone(data)) };
};
// Get(id, visit) walks the node and its children with a context of zero bounds, as nothing is laid out here; with a
// predicate first (the export at the end), it finds nothing.
const Get = (from, visit) => {
  if (typeof from !== "string") return [];
  const walk = (node, parentCtx) => {
    const ctx = { node, parentCtx, bounds: { x: 0, y: 0, width: 0, height: 0 } };
    visit(node, ctx);
    for (const child of node.children || []) walk(child, ctx);
  };
  walk(byId.get(from), null);
  return [];
};
const Delete = (id) => {
  for (const node of byId.values()) if (node.children) node.children = node.children.filter((child) => child.id !== id);
  byId.delete(id);
};
for (const line of readFileSync(0, "utf8").split("\\n")) {
  if (!line.startsWith("execute(")) continue;
  const { input } = JSON.parse(line.slice("execute(".length, -1));
  runInNewContext(input, { document: "document", Insert, Replace, Get, Delete, Print: () => {}, Export: () => {} });
}
writeFileSync(output, JSON.stringify(doc));
process.exit(1);
`;

// The screens a generator target draws with the in-memory pen.dev above, as the children of its .pen.
const drawnScreens = (t, generator, target) => {
  const root = mkdtempSync(join(tmpdir(), "design-generator-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pen"), DRAWING_PEN);
  chmodSync(join(bin, "pen"), 0o755);
  cpSync(join(design, generator), join(root, "design", generator), { recursive: true });
  cpSync(join(design, "move-pngs.mjs"), join(root, "design/move-pngs.mjs"));
  const run = spawnSync(process.execPath, [join(root, "design", generator, "build.mjs"), target], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.match(run.stderr, /pen failed/);
  return JSON.parse(readFileSync(join(root, "design", generator, `${target}.pen`), "utf8")).children;
};
const versionedScreens = (generator, target) =>
  JSON.parse(readFileSync(join(design, generator, `${target}.pen`), "utf8")).children;

// Both the screens the generator draws now and the versioned ones pen.dev drew, so neither can drop the state.
const bothDrawings = (t, generator, target) => [
  ["drawn", drawnScreens(t, generator, target)],
  ["versioned", versionedScreens(generator, target)],
];
// A node pen.dev doesn't draw, nor anything under it: turned off or fully transparent.
const hidden = (node) => node.enabled === false || node.opacity === 0;
const screenNamed = (screens, name) => {
  const screen = screens.find((n) => n.name === `${name} · pending founder approval`);
  assert.ok(screen, `no screen ${name}`);
  assert.ok(!hidden(screen), `the screen ${name} is hidden`);
  return screen;
};
// The nodes a screen shows: the node, its children and what a Replace put in an instance, leaving out a hidden node
// with everything under it. A state hidden one level up is not shown, so a test never finds it (review 1 of #401).
const nodesIn = (node) =>
  hidden(node)
    ? []
    : [
        node,
        ...(node.children ?? []).flatMap(nodesIn),
        ...Object.values(node.descendants ?? {})
          .filter((d) => d.type)
          .flatMap(nodesIn),
      ];
const shownChildren = (node) => (node.children ?? []).filter((n) => !hidden(n));
const framed = (screen, name) => {
  const frame = nodesIn(screen).find((n) => n.type === "frame" && n.name === name);
  assert.ok(frame, `no frame ${name} in ${screen.name}`);
  return frame;
};
const field = (instance, part) => {
  const written = instance.descendants?.[`${instance.ref}-${part}`];
  return written && !hidden(written) ? written.content : undefined;
};
// The Library / Sync option rows of the tree and the Collections / Selected item rows of Selected.
const treeOptions = (screen) =>
  nodesIn(framed(screen, "Tree"))
    .filter((n) => n.type === "ref" && n.ref.startsWith("agora:sync-option-"))
    .map((n) => [n.ref.slice("agora:sync-option-".length), field(n, "name"), field(n, "kind")]);
const selectedItems = (screen) =>
  nodesIn(framed(screen, "Selected"))
    .filter((n) => n.type === "ref" && n.ref.startsWith("agora:selected-item-"))
    .map((n) => [n.ref.slice("agora:selected-item-".length), field(n, "name"), field(n, "path")]);

// fails if: the refused removal stops naming the Rooms the Collection is in, a state #241 asks for (review 1 of #267)
test("241-library-collections collections: removing a Collection that is in Rooms is refused and names them", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "241-library-collections", "collections")) {
    const dialog = shownChildren(screenNamed(screens, "Library / Collections / Remove refused")).find(
      (n) => n.name === "Dialog",
    );
    assert.equal(dialog?.ref, "agora:dialog-alert-small-submit-error", drawing);
    const rooms = nodesIn(dialog.descendants["agora:dialog-alert-small-submit-error-body"])
      .filter((n) => n.type === "text")
      .map((n) => n.content);
    assert.deepEqual(rooms, ["Weekly sync", "Admin: Carla Dias", "Launch plan", "Admin: Bruno Costa"], drawing);
  }
});

// fails if: the tree has no folder of Google Drive or no whole Connection picked, states #241 asks for (review 1 of #267)
test("241-library-collections editor: picking shows a folder of Google Drive and a whole Connection", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "241-library-collections", "editor")) {
    const tree = treeOptions(screenNamed(screens, "Library / Collections / New collection · Picking"));
    assert.deepEqual(
      tree.filter(([, name]) => ["Google Drive", "Product specs", "Board", "Marketing", "Files"].includes(name)),
      [
        ["mixed", "Google Drive", "Whole Connection"],
        ["checked", "Product specs", "Folder"],
        ["unchecked", "Board", "Folder"],
        ["unchecked", "Marketing", "Shared drive"],
        ["checked", "Files", "Whole Connection"],
      ],
      drawing,
    );
  }
});

// fails if: something checked in the tree is not in Selected, or the other way round (review 1 of #267)
test("241-library-collections editor: Selected lists what is checked in the tree", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "241-library-collections", "editor")) {
    for (const name of [
      "Library / Collections / New collection · Picking",
      "Library / Collections / Edit collection · Deleted at the source",
    ]) {
      const screen = screenNamed(screens, name);
      const checked = treeOptions(screen).filter(([state]) => state === "checked");
      const selected = selectedItems(screen).filter(([state]) => state === "default");
      assert.deepEqual(
        checked.map(([, n]) => n),
        ["Roadmap", "Specs", "Team handbook", "Product specs", "Files"],
        `${drawing}: ${name}`,
      );
      assert.deepEqual(
        selected.map(([, n]) => n),
        ["Roadmap", "Specs", "Team handbook", "Product specs", "Files"],
        `${drawing}: ${name}`,
      );
    }
  }
});

// fails if: the edit screen stops listing, marked, what was deleted at the source, a state #241 asks for (review 1 of #267)
test("241-library-collections editor: a Collection lists what was deleted at the source, marked", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "241-library-collections", "editor")) {
    const screen = screenNamed(screens, "Library / Collections / Edit collection · Deleted at the source");
    assert.deepEqual(
      selectedItems(screen).filter(([state]) => state === "missing"),
      [["missing", "Pricing 2025", "Notion · Product wiki · Page"]],
      drawing,
    );
    // It is gone from the source, so the tree, which shows only what exists there, leaves it out.
    assert.deepEqual(
      treeOptions(screen).filter(([, n]) => n === "Pricing 2025"),
      [],
      drawing,
    );
  }
});

// The library instances of a screen whose ref starts with the prefix, as [the rest of the ref, ...the parts asked].
const refsIn = (node, prefix) => nodesIn(node).filter((n) => n.type === "ref" && n.ref.startsWith(`agora:${prefix}`));
const instances = (node, prefix, ...parts) =>
  refsIn(node, prefix).map((n) => [n.ref.slice(`agora:${prefix}`.length), ...parts.map((part) => field(n, part))]);
// The names of the nodes an instance shows: those of its component in the versioned library (build-lib.test.mjs keeps
// it equal to what the generator writes) and those the screen put over it. A variant is only a name; what the person
// can click is a node.
const library = JSON.parse(readFileSync(join(design, "spike-pen/agora.lib.pen"), "utf8")).children;
const partsOf = (instance) => {
  const component = library.find((n) => n.id === instance.ref.slice("agora:".length));
  assert.ok(component, `no component ${instance.ref} in the library`);
  return [...nodesIn(component), ...nodesIn(instance)].map((n) => n.name);
};
// Every text a node shows: its own texts and the content the screen wrote over its instances.
const textsIn = (node) =>
  nodesIn(node).flatMap((n) => [
    ...(n.type === "text" ? [n.content] : []),
    ...Object.values(n.descendants ?? {})
      .filter((d) => !d.type && !hidden(d) && typeof d.content === "string")
      .map((d) => d.content),
  ]);
const agentAnswer = (screen) => {
  const answer = nodesIn(screen).find((n) => n.type === "ref" && n.ref === "agora:message-agent-default");
  assert.ok(answer, `no agent answer in ${screen.name}`);
  return answer;
};

// fails if: the dialog stops listing the Collections the admin can add, with the one already in the Room marked (#242)
test("242-room-collections collections: adding lists the Collections the admin has access to, marking the linked one", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "242-room-collections", "collections")) {
    const add = screenNamed(screens, "Room / Collections / Add");
    assert.deepEqual(
      instances(add, "collection-option-", "name"),
      [
        ["unchecked", "Onboarding"],
        ["linked", "Product docs"],
        ["checked", "Sales playbook"],
      ],
      drawing,
    );
    assert.ok(textsIn(add).includes("Add 1 Collection"), drawing);
    const none = screenNamed(screens, "Room / Collections / Add · No access");
    assert.deepEqual(instances(none, "collection-option-"), [], drawing);
    assert.ok(textsIn(none).includes("You don't have access to any Collection"), drawing);
  }
});

// fails if: a member who is not a Room admin is offered to add or remove a Collection (#242)
test("242-room-collections collections: only a Room admin adds and removes Collections", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "242-room-collections", "collections")) {
    const admin = framed(screenNamed(screens, "Room / Collections / Admin view"), "Collections panel");
    assert.deepEqual(
      instances(admin, "linked-collection-", "name"),
      [
        ["admin", "Product docs"],
        ["admin", "Sales playbook"],
      ],
      drawing,
    );
    assert.ok(textsIn(admin).includes("Add collection"), drawing);
    for (const collection of refsIn(admin, "linked-collection-")) {
      assert.ok(shownParts(collection).includes("Remove"), `${drawing}: ${collection.ref} has no Remove for the admin`);
    }
    const member = framed(screenNamed(screens, "Room / Collections / Member view"), "Collections panel");
    assert.equal(refsIn(member, "linked-collection-").length, 2, drawing);
    for (const name of ["Room / Collections / Member view", "Room / Collections / Member view · None"]) {
      const panel = framed(screenNamed(screens, name), "Collections panel");
      assert.ok(
        instances(panel, "linked-collection-").every(([view]) => view === "member"),
        `${drawing}: ${name}`,
      );
      for (const collection of refsIn(panel, "linked-collection-")) {
        assert.ok(!partsOf(collection).includes("Remove"), `${drawing}: ${name} offers Remove on ${collection.ref}`);
      }
      assert.ok(!textsIn(panel).includes("Add collection"), `${drawing}: ${name}`);
      assert.ok(textsIn(panel).includes("Only Room admins add and remove Collections."), `${drawing}: ${name}`);
    }
  }
});

// fails if: the conversation stops showing a line when a Collection is added to the Room or removed from it (#242)
test("242-room-collections collections: everyone sees a line when a Collection is added or removed", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "242-room-collections", "collections")) {
    const conversation = framed(screenNamed(screens, "Room / Collections / Added and removed"), "Conversation");
    assert.deepEqual(
      instances(conversation, "system-line-collection-", "text"),
      [
        ["added", "Carla Dias added the Collection Sales playbook"],
        ["removed", "Carla Dias removed the Collection Onboarding"],
      ],
      drawing,
    );
  }
});

// fails if: an answer stops numbering its citations inline with the icon of each source, or stops listing each source
// once, in the order of the numbers, at the end (#2, citation)
test("242-room-collections citations: an answer numbers each source inline and lists them at the end", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "242-room-collections", "citations")) {
    const three = agentAnswer(screenNamed(screens, "Room / Citations / Three sources"));
    assert.deepEqual(
      instances(three, "citation-", "number"),
      [
        ["notion-default", "1"],
        ["google-drive-default", "2"],
        ["file-default", "3"],
      ],
      drawing,
    );
    assert.deepEqual(
      instances(three, "source-item-", "number", "title"),
      [
        ["notion-default", "1", "Roadmap"],
        ["google-drive-default", "2", "Pricing review"],
        ["file-default", "3", "Support plan.pdf"],
      ],
      drawing,
    );
    const one = agentAnswer(screenNamed(screens, "Room / Citations / One source"));
    assert.deepEqual(instances(one, "citation-", "number"), [["notion-default", "1"]], drawing);
    assert.deepEqual(instances(one, "source-item-", "number"), [["notion-default", "1"]], drawing);
    // Two marks on one passage sit side by side, and each source is listed once.
    const two = agentAnswer(screenNamed(screens, "Room / Citations / Two marks in one passage"));
    const lines = nodesIn(two).filter((n) => n.type === "frame" && n.name === "Line");
    const marks = lines.map(
      (line) => (line.children ?? []).filter((n) => n.type === "ref" && n.ref.startsWith("agora:citation-")).length,
    );
    assert.ok(marks.includes(2), `${drawing}: ${marks}`);
    assert.deepEqual(
      instances(two, "source-item-", "number").map(([, n]) => n),
      ["1", "2"],
      drawing,
    );
  }
});

// fails if: hovering or focusing a citation stops showing the passage with its title and source, or a citation of a
// document deleted at the source still offers to open it (#2, citation)
test("242-room-collections citations: the card shows the passage, and a deleted document can't be opened", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "242-room-collections", "citations")) {
    for (const [name, mark, card, title] of [
      ["Room / Citations / Hover", "notion-hover", "notion-default", "Roadmap"],
      ["Room / Citations / Keyboard focus", "file-focus", "file-default", "Support plan.pdf"],
    ]) {
      const screen = screenNamed(screens, name);
      assert.ok(
        instances(agentAnswer(screen), "citation-").some(([state]) => state === mark),
        `${drawing}: ${name}`,
      );
      const cards = instances(screen, "citation-card-", "title", "passage");
      assert.equal(cards.length, 1, `${drawing}: ${name}`);
      assert.deepEqual(cards[0].slice(0, 2), [card, title], `${drawing}: ${name}`);
      assert.ok(cards[0][2], `${drawing}: ${name} has no passage`);
      assert.ok(shownParts(refsIn(screen, "citation-card-")[0]).includes("Open"), `${drawing}: ${name} has no Open`);
    }
    const deleted = screenNamed(screens, "Room / Citations / Deleted at the source");
    assert.ok(
      instances(agentAnswer(deleted), "citation-").some(([state]) => state === "notion-missing"),
      drawing,
    );
    assert.deepEqual(
      instances(agentAnswer(deleted), "source-item-", "title").filter(([state]) => state.endsWith("-missing")),
      [["notion-missing", "Pricing 2025"]],
      drawing,
    );
    assert.deepEqual(
      instances(deleted, "citation-card-", "title").map(([state, title]) => [state, title]),
      [["notion-missing", "Pricing 2025"]],
      drawing,
    );
    for (const card of refsIn(deleted, "citation-card-")) {
      assert.ok(!partsOf(card).includes("Open"), `${drawing}: the deleted document offers Open on ${card.ref}`);
    }
  }
});

// The gate's or the checker's decision a run row shows: the label of the Badge the screen put in the cell, or the dash.
const decisionIn = (row, part) => {
  const badge = row.descendants?.[`${row.ref}-${part}-badge`];
  if (badge && hidden(badge)) return row.descendants[`${row.ref}-${part}-none`]?.enabled ? "—" : undefined;
  return badge?.descendants && Object.values(badge.descendants)[0].content;
};
const runRows = (screen) => refsIn(screen, "run-row-");
const gateAudit = (t) => [...bothDrawings(t, "300-gate-audit", "runs"), ...bothDrawings(t, "300-gate-audit", "detail")];

// fails if: the list stops showing one of the gate's or the checker's decisions #300 asks for, or their columns
test("300-gate-audit runs: the list shows every decision of the gate and of the checker", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "300-gate-audit", "runs")) {
    const screen = screenNamed(screens, "Manage / Runs / Gate and checker");
    const columns = shownChildren(framed(screen, "Columns"))
      .filter((n) => n.type === "text")
      .map((n) => n.content);
    assert.deepEqual(columns.slice(-3), ["State", "Gate", "Checker"], drawing);
    const rows = runRows(screen);
    assert.deepEqual(
      [...new Set(rows.map((row) => decisionIn(row, "gate")))].sort(),
      ["Held", "Redone ×1", "Redone ×2", "Released", "—"],
      drawing,
    );
    assert.deepEqual(
      [...new Set(rows.map((row) => decisionIn(row, "checker")))].sort(),
      ["Error", "Flagged", "Not flagged", "—"],
      drawing,
    );
  }
});

// fails if: a filter of #300 lists a run it should leave out, or its empty list stops saying so
test("300-gate-audit runs: Held or redone and Flagged list only their runs, and say when there are none", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "300-gate-audit", "runs")) {
    const open = screenNamed(screens, "Manage / Runs / Decision filter open");
    assert.deepEqual(
      instances(framed(open, "Popover"), "menu-item-", "label").map(([, label]) => label),
      ["All decisions", "Held or redone", "Flagged"],
      drawing,
    );
    const held = runRows(screenNamed(screens, "Manage / Runs / Held or redone"));
    assert.deepEqual(
      held.map((row) => decisionIn(row, "gate")),
      ["Redone ×2", "Held", "Redone ×1"],
      drawing,
    );
    const flagged = runRows(screenNamed(screens, "Manage / Runs / Flagged"));
    assert.deepEqual(
      flagged.map((row) => decisionIn(row, "checker")),
      ["Flagged", "Flagged"],
      drawing,
    );
    for (const [name, text] of [
      ["Manage / Runs / Held or redone · Empty", "No held or redone runs in this period."],
      ["Manage / Runs / Flagged · Empty", "No flagged runs in this period."],
    ]) {
      const empty = screenNamed(screens, name);
      assert.deepEqual(runRows(empty), [], `${drawing}: ${name}`);
      assert.ok(textsIn(empty).includes(text), `${drawing}: ${name}`);
    }
  }
});

// fails if: the detail stops listing the gate's decisions in order, each with its time and reason, or the checker's
// score (#300)
test("300-gate-audit detail: a run's detail lists the gate's decisions in order and the checker's result", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "300-gate-audit", "detail")) {
    const redone = screenNamed(screens, "Manage / Runs / Detail · Redone and flagged");
    assert.deepEqual(
      instances(framed(redone, "Decisions"), "gate-step-", "time", "reason"),
      [
        ["redone", "14:02:11", "permissions changed"],
        ["redone", "14:02:19", "citation outside the Room"],
        ["released", "14:02:26", "posted to the Room"],
      ],
      drawing,
    );
    assert.deepEqual(instances(redone, "checker-result-", "detail"), [["flagged", "Score 0.91"]], drawing);
    const held = screenNamed(screens, "Manage / Runs / Detail · Held");
    assert.deepEqual(
      instances(framed(held, "Decisions"), "gate-step-").map(([decision]) => decision),
      ["redone", "redone", "held"],
      drawing,
    );
    assert.deepEqual(
      instances(held, "checker-result-").map(([result]) => result),
      ["none"],
      drawing,
    );
    const error = screenNamed(screens, "Manage / Runs / Detail · Released, checker error");
    assert.deepEqual(
      instances(error, "checker-result-", "detail"),
      [["error", "timeout · no answer in 10 s"]],
      drawing,
    );
  }
});

// The names of the nodes an instance shows, leaving out what its component or the screen turned off.
const shownParts = (instance) => {
  const component = library.find((n) => n.id === instance.ref.slice("agora:".length));
  assert.ok(component, `no component ${instance.ref} in the library`);
  const override = (node) => instance.descendants?.[`agora:${node.id}`] ?? {};
  const walk = (node) =>
    hidden({ ...node, ...override(node) }) ? [] : [node.name, ...(node.children ?? []).flatMap(walk)];
  return hidden(instance) ? [] : walk(component);
};
// Every text an instance shows, in order: those of its component in the versioned library and of the instances nested
// in it, with what the library and the screen wrote over them, leaving out what is turned off or fully transparent.
// The screen names a node by the ids of the nested instances it is in and its own ("agora:a/agora:b"); the library,
// by its id inside the nested component. Frames add nothing to the name.
const shownTexts = (instance) => {
  const component = (ref) => {
    const found = library.find((n) => n.id === ref.replace(/^agora:/, ""));
    assert.ok(found, `no component ${ref} in the library`);
    return found;
  };
  const visit = (node, refs, layers) => {
    const path = [...refs, node.id];
    const written = ({ depth, prefix, descendants }) =>
      descendants?.[
        path
          .slice(depth)
          .map((id) => `${prefix}${id}`)
          .join("/")
      ];
    // The innermost layer first, so what the screen wrote wins over what the library did.
    const shown = Object.assign({}, node, ...layers.toReversed().map(written));
    if (hidden(shown)) return [];
    if (shown.type === "text") return [shown.content];
    if (shown.type === "ref") {
      // A library component names the nodes of the instances in it by their bare ids; a screen, by the ids with the
      // library's alias, also for an instance it put in a replacement (the draft of the composer, #381).
      const screenRef = Object.keys(shown.descendants ?? {}).some((key) => key.startsWith("agora:"));
      const nested = [
        ...layers,
        { depth: path.length, prefix: screenRef ? "agora:" : "", descendants: shown.descendants },
      ];
      return component(shown.ref).children.flatMap((c) => visit(c, path, nested));
    }
    return (shown.children ?? []).flatMap((c) => visit(c, refs, layers));
  };
  if (hidden(instance)) return [];
  return component(instance.ref).children.flatMap((c) =>
    visit(c, [], [{ depth: 0, prefix: "agora:", descendants: instance.descendants }]),
  );
};
const ROOM_ACCESS_FILES = ["access", "collections", "suspension"];

// fails if: Add people lets an admin add someone without access to every Collection of the Room, or stops naming what
// they lack and offering Request access, the confirmation or the refusal of a race (#299; #3, P1 and P6)
test("299-room-access access: who lacks a Collection of the Room can't be added, and an admin can request access", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "299-room-access", "access")) {
    const missing = screenNamed(screens, "Room / Add people / Missing access");
    assert.deepEqual(
      instances(missing, "candidate-row-", "name", "missing-text"),
      [
        ["checked", "Diego Rocha", undefined],
        ["unchecked", "Elisa Prado", undefined],
        ["missing-access", "Bruno Lima", "No access to Sales playbook"],
        ["missing-access", "Hugo Martins", "No access to Product docs and Sales playbook"],
      ],
      drawing,
    );
    for (const row of refsIn(missing, "candidate-row-missing-access")) {
      assert.ok(shownParts(row).includes("Request access"), `${drawing}: ${field(row, "name")} has no Request access`);
    }
    for (const row of refsIn(missing, "candidate-row-checked")) {
      assert.ok(!shownParts(row).includes("Request access"), drawing);
    }
    const requested = screenNamed(screens, "Room / Add people / Access requested");
    assert.deepEqual(instances(requested, "candidate-row-requested", "name"), [["", "Bruno Lima"]], drawing);
    assert.ok(
      textsIn(requested).some((s) => s.startsWith("We emailed the Owners")),
      `${drawing}: no confirmation of the request`,
    );
    const refused = screenNamed(screens, "Room / Add people / Refused after choosing");
    const dialog = shownChildren(refused).find((n) => n.name === "Dialog");
    assert.equal(dialog?.ref, "agora:dialog-form-medium-submit-error", drawing);
    assert.equal(field(dialog, "note"), "Elisa Prado lost access to Sales playbook, so they weren't added.", drawing);
    assert.deepEqual(
      instances(refused, "candidate-row-", "name").filter(([, name]) => name === "Elisa Prado"),
      [["missing-access", "Elisa Prado"]],
      drawing,
    );
  }
});

// fails if: a screen of #300 shows a message of the conversation or the composer, whose text P11 keeps out
test("300-gate-audit: no screen shows a message, an answer or the composer", (t) => {
  for (const [drawing, screens] of gateAudit(t)) {
    for (const screen of screens) {
      const conversation = nodesIn(screen).filter(
        (n) => n.type === "ref" && /^agora:(message-|composer-|reply-quote|working-line-)/.test(n.ref),
      );
      assert.deepEqual(conversation, [], `${drawing}: ${screen.name}`);
    }
  }
});

// fails if: adding a Collection that members of the Room can't read is offered, or the refusal stops listing them,
// five at most and how many more (#299; #3, E3)
test("299-room-access collections: a Collection some members can't read is refused with who they are", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "299-room-access", "collections")) {
    const refused = screenNamed(screens, "Room / Collections / Add refused");
    const dialog = shownChildren(refused).find((n) => n.name === "Dialog");
    assert.equal(dialog?.ref, "agora:dialog-form-medium-default", drawing);
    assert.equal(dialog.descendants["agora:dialog-form-medium-default-primary"]?.enabled, false, drawing);
    const people = framed(refused, "Without access");
    assert.deepEqual(
      textsIn(people),
      [
        "BL",
        "Bruno Lima",
        "EP",
        "Elisa Prado",
        "FN",
        "Fábio Nunes",
        "GR",
        "Gabriela Reis",
        "HM",
        "Hugo Martins",
        "+2 more",
      ],
      drawing,
    );
  }
});

// fails if: a screen of #299 still says that everyone in the Room reads answers from a Collection they can't access,
// the leak accepted until #3 (D14)
test("299-room-access: no screen says that people without access read the answers", (t) => {
  for (const file of ROOM_ACCESS_FILES) {
    for (const [drawing, screens] of bothDrawings(t, "299-room-access", file)) {
      assert.notEqual(screens.length, 0, `${drawing}: ${file} has no screens`);
      for (const screen of screens) {
        for (const text of textsIn(screen)) {
          assert.doesNotMatch(
            text,
            /without access to the Collection|reads (those|their) answers/,
            `${drawing}: ${screen.name}`,
          );
        }
      }
    }
  }
});

// The only texts a screen of #300 may show (P11): labels, columns, reasons, sample names, times, scores and the
// figures of a run. A sentence of a message or of an answer is none of these, so it fails the test below.
const GATE_AUDIT_TEXTS = new Set([
  // the header, the tabs, the filters, the columns, the decisions and the notes
  ...["", "—", "Agora", "Acme", "Manage", "Members", "Runs", "Sign out", "Load more", "Today", "Last 7 days"],
  ...["All agents", "All decisions", "All rooms", "All runs", "All states", "Held or redone", "Flagged"],
  ...["Agent", "Room", "Asked by", "Started", "Duration", "Steps", "Tokens", "Cost", "Estimated cost", "State"],
  ...["Gate", "Checker", "Done", "Working", "Failed", "Held", "Redone", "Redone ×1", "Redone ×2", "Released"],
  ...["Error", "Not flagged", "No flagged runs in this period.", "No held or redone runs in this period."],
  "Every run of an agent in Acme: who asked for it, what it cost and what the gate and the checker decided about its answer. Costs are estimates, from the tokens the model's provider reports and the model's prices.",
  'Each answer is checked before it reaches the Room. When a check fails, the answer is written again, up to 2 times, and the Room keeps seeing "Atlas is writing…".',
  'Each answer is checked before it reaches the Room. When a check fails, the answer is written again, up to 2 times, and the Room keeps seeing "Echo is writing…".',
  "Reads the answer after it's posted and records what it finds. For now it only observes: it never holds or releases an answer.",
  "The run posted nothing, so there was nothing to check.",
  "Only decisions, times and scores are kept here. The text of the answer is never shown.",
  // the reasons of the gate, of a failed run and of the checker
  ...["permissions changed", "citation outside the Room", "posted to the Room", "model refused", "step limit"],
  ...["permissions changed · no redos left, nothing was posted", "timeout", "timeout · no answer in 10 s"],
  // sample names: agents, people and their initials, Rooms
  ...["Atlas", "Echo", "Scribe", "Ana Souza", "Bruno Lima", "Carla Dias", "Diego Rocha", "Elisa Prado"],
  ...["AC", "AS", "AN", "general", "hiring", "launch-plan", "design-review", "research"],
  // the placeholders of the library components the screens place
  ...["Badge", "Button", "Menu item", "Select", "Tab"],
]);
const GATE_AUDIT_FIGURES = [
  /^\d{2}:\d{2}:\d{2}$/, // a time
  /^Oct \d{1,2}, \d{2}:\d{2}:\d{2}$/, // a run's start
  /^Score \d\.\d{2}$/, // the checker's score
  /^\$\d+\.\d{2,4}$/, // a cost
  /^(\d+m )?\d+s$|^\d+m$/, // a duration
  /^\d+$/, // steps
  /^\d+(\.\d)?k? \/ \d+(\.\d)?k?$/, // tokens in / out
  /^run_[0-9A-Z]{16}$/, // a run's id
  /^v\d · gpt-4\.1(-mini|-nano)?$/, // an agent's version and model
  /^\d+ runs · Oct \d{1,2}( – Oct \d{1,2})?$/, // the count of the list
];
const allowedGateAuditText = (text) =>
  GATE_AUDIT_TEXTS.has(text) || GATE_AUDIT_FIGURES.some((figure) => figure.test(text));

// fails if: a screen of #300, or a library component it places, shows a text that is not a label, a column, a
// reason, a sample name, a time or a score, such as the text of an answer (review 1 of #352)
test("300-gate-audit: every text a screen shows is a label, a reason, a sample name, a time or a score", (t) => {
  for (const [drawing, screens] of gateAudit(t)) {
    for (const screen of screens) {
      const placed = nodesIn(screen)
        .filter((n) => n.type === "ref")
        .map((n) => library.find((c) => c.id === n.ref.slice("agora:".length)));
      const texts = [...textsIn(screen), ...placed.flatMap((component) => textsIn(component))];
      assert.deepEqual(
        texts.filter((text) => !allowedGateAuditText(text)),
        [],
        `${drawing}: ${screen.name}`,
      );
    }
  }
});

// fails if: the Members panel stops marking a suspended member for the admin and the others (the row, its visible
// "Suspended" badge or the admin's menu), or the conversation stops
// saying who was suspended and who is back (#299; #3, P5)
test("299-room-access suspension: everyone left in the Room sees who is suspended and who is back", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "299-room-access", "suspension")) {
    for (const [name, menu] of [
      ["Room / Members / Suspended · Admin view", true],
      ["Room / Members / Suspended · Member view", false],
    ]) {
      const panel = framed(screenNamed(screens, name), "Members panel");
      const suspended = refsIn(panel, "member-row-suspended");
      assert.deepEqual(
        suspended.map((row) => field(row, "name")),
        ["Bruno Lima"],
        `${drawing}: ${name}`,
      );
      assert.equal(shownParts(suspended[0]).includes("Row menu"), menu, `${drawing}: ${name}`);
      // The mark, not only the dimmed name, says the member is suspended (#299; #3, P5; review 1 of #350).
      assert.deepEqual(shownTexts(suspended[0]), ["BL", "Bruno Lima", "Suspended", "Member"], `${drawing}: ${name}`);
    }
    const conversation = framed(screenNamed(screens, "Room / Conversation / Suspended and back"), "Conversation");
    assert.deepEqual(
      [
        ...instances(conversation, "system-line-suspended", "text"),
        ...instances(conversation, "system-line-reinstated", "text"),
      ],
      [
        ["", "Bruno Lima lost access to Sales playbook and is suspended"],
        ["", "Bruno Lima is back"],
      ],
      drawing,
    );
  }
});

// fails if: a screen of the suspended person shows anything of the Room but its name: a message, an author, a
// Collection, the composer (#299; #3, P5 and P7)
test("299-room-access suspension: the suspended person sees only the Room's name", (t) => {
  const others = [
    "Carla Dias",
    "Diego Rocha",
    "Ana Souza",
    "Fábio Nunes",
    "Gabriela Reis",
    "Hugo Martins",
    "Iara Costa",
  ];
  for (const [drawing, screens] of bothDrawings(t, "299-room-access", "suspension")) {
    for (const [name, body] of [
      [
        "Work / No access / Room open",
        "You no longer have access to a Collection this Room uses. An Owner can give it back.",
      ],
      [
        "Work / No access / Stream ended",
        "You no longer have access to a Collection this Room uses. An Owner can give it back.",
      ],
      [
        "Work / No access / General after joining",
        "This Room uses a Collection you don't have access to yet. An Owner can give it to you.",
      ],
    ]) {
      const room = framed(screenNamed(screens, name), "Room");
      const texts = textsIn(room);
      assert.ok(texts.includes(body), `${drawing}: ${name}`);
      assert.deepEqual(
        texts.filter((s) =>
          [...others, "Bruno Lima", "Elisa Prado", "Product docs", "Sales playbook"].some((w) => s.includes(w)),
        ),
        [],
        `${drawing}: ${name}`,
      );
      assert.deepEqual(
        nodesIn(room)
          .filter(
            (n) => n.type === "ref" && /agora:(message|system-line|composer|linked-collection|member-row)/.test(n.ref),
          )
          .map((n) => n.ref),
        [],
        `${drawing}: ${name}`,
      );
    }
    const list = framed(screenNamed(screens, "Work / No access / Room list"), "Room item / launch-plan");
    assert.ok(textsIn(list).includes("No access"), drawing);
  }
});

// #381: the nodes a screen shows, also those a Replace put in an instance, leaving out a hidden node with everything
// under it. The in-memory pen.dev keeps the replacing node under the instance's descendants (with a type); pen.dev
// writes it among the children of the replaced node's parent.
const placedIn = (node) =>
  hidden(node)
    ? []
    : [
        node,
        ...(node.children ?? []).flatMap(placedIn),
        ...Object.values(node.descendants ?? {}).flatMap((d) =>
          d.type ? placedIn(d) : hidden(d) ? [] : (d.children ?? []).flatMap(placedIn),
        ),
      ];
// Every text a screen shows, in order: its own text nodes and what each instance shows, leaving out what is turned off
// or fully transparent.
const screenTexts = (node) => {
  if (hidden(node)) return [];
  if (node.type === "text") return [node.content];
  if (node.type === "ref") return shownTexts(node);
  return (node.children ?? []).flatMap(screenTexts);
};
const SEVERAL_FILES = ["labels", "lines", "composer"];
const severalScreens = (t) =>
  SEVERAL_FILES.flatMap((file) =>
    bothDrawings(t, "381-several-agents", file).map(([d, screens]) => [d, file, screens]),
  );
// The request of a screen: the message of the person who asked, found by the words of its text.
const requestIn = (screen, words) => {
  const found = placedIn(screen).filter(
    (n) => n.type === "ref" && n.ref.startsWith("agora:message-") && shownTexts(n).includes(words),
  );
  assert.equal(found.length, 1, `${screen.name}: ${found.length} messages with "${words}"`);
  return found[0];
};
// The mentions of a message and the run label after each, in order: ["@Analista", "working-member", ["Working", "Stop"]].
const mentionLabels = (message) =>
  placedIn(message)
    .filter((n) => n.type === "ref" && /^agora:(mention-agent-message|run-label-)/.test(n.ref))
    .map((n) =>
      n.ref === "agora:mention-agent-message"
        ? shownTexts(n)[0]
        : [n.ref.slice("agora:run-label-".length), shownTexts(n)],
    );

// fails if: a request stops showing, beside each @agent, the state of its run, with Stop or Remove from queue for a
// member of the Room, with two and three agents in one message (#381; epic #4, P1, P11 and P13)
test("381-several-agents labels: beside each @agent of a request, the state of its run and the gesture", (t) => {
  const cases = [
    [
      "Room / Several agents / Two agents · One waiting",
      "pull last week's signup numbers",
      [
        "@Analista",
        ["working-member", ["Working", "·", "Stop"]],
        "@Redator",
        ["waiting-member", ["Waiting for @Analista", "·", "Stop"]],
      ],
    ],
    [
      "Room / Several agents / Three agents · One queued",
      "pull last week's signup numbers",
      [
        "@Analista",
        ["working-member", ["Working", "·", "Stop"]],
        "@Redator",
        ["waiting-member", ["Waiting for @Analista", "·", "Stop"]],
        "@Atlas",
        ["queued-member", ["Queued", "·", "Remove from queue"]],
      ],
    ],
    [
      "Room / Several agents / Awaiting approval · Scrolled up",
      "open an issue for the drop-off",
      [
        "@Atlas",
        ["awaiting-approval-member", ["Awaiting approval", "·", "Stop"]],
        "@Redator",
        ["working-member", ["Working", "·", "Stop"]],
      ],
    ],
    [
      "Room / Several agents / Same agent · Queued",
      "summarize the launch risks",
      ["@Atlas", ["working-member", ["Working", "·", "Stop"]]],
    ],
    [
      "Room / Several agents / Same agent · Queued",
      "draft the review agenda",
      ["@Atlas", ["queued-member", ["Queued", "·", "Remove from queue"]]],
    ],
  ];
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "labels")) {
    for (const [name, words, expected] of cases) {
      const request = requestIn(screenNamed(screens, name), words);
      assert.deepEqual(mentionLabels(request), expected, `${drawing}: ${name}`);
    }
  }
});

// fails if: the Owner who only reads the Room gets Stop or Remove from queue, or a composer (#381; epic #4, P10)
test("381-several-agents labels: the Owner who only reads sees the states without the gestures", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "labels")) {
    const screen = screenNamed(screens, "Room / Several agents / Owner reading");
    assert.deepEqual(
      mentionLabels(requestIn(screen, "pull last week's signup numbers")),
      ["@Analista", ["working-reader", ["Working"]], "@Redator", ["waiting-reader", ["Waiting for @Analista"]]],
      drawing,
    );
    assert.deepEqual(refsIn(screen, "composer-"), [], drawing);
    assert.equal(refsIn(screen, "read-only-bar-default").length, 1, drawing);
  }
});

// fails if: the line at the end of the conversation stops naming the agents working, or stops saying that one waits
// for another, or counts the run that awaits approval as working (#381; #349 "Several"; epic #4, P1 and P11)
test("381-several-agents labels: the working line names the agents working and who waits for whom", (t) => {
  const cases = [
    [
      "Room / Several agents / Two agents · One waiting",
      "working-line-several-inline",
      ["Analista and Redator", "are working · Redator is waiting for @Analista"],
    ],
    [
      "Room / Several agents / Three agents · One queued",
      "working-line-several-inline",
      ["Atlas, Analista and 1 more", "are working · Redator is waiting for @Analista"],
    ],
    ["Room / Several agents / Awaiting approval · Scrolled up", "working-line-one-pinned", ["Redator", "is writing…"]],
    [
      "Room / Several agents / Same agent · Queued",
      "working-line-with-queue-inline",
      ["Atlas", "is working · 1 waiting"],
    ],
    [
      "Room / Several agents / Owner reading",
      "working-line-several-inline",
      ["Analista and Redator", "are working · Redator is waiting for @Analista"],
    ],
  ];
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "labels")) {
    for (const [name, variant, texts] of cases) {
      const lines = refsIn(screenNamed(screens, name), "working-line-");
      assert.deepEqual(
        lines.map((line) => [line.ref.slice("agora:".length), shownTexts(line)]),
        [[variant, texts]],
        `${drawing}: ${name}`,
      );
    }
  }
});

// fails if: Stop stops someone's run without asking, or the question stops saying that nothing of the answer is posted
// and that what was done in other tools stays done (#381; epic #4, P10; docs/DESIGN.md, "Ação destrutiva")
test("381-several-agents labels: Stop asks first and says what happens", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "labels")) {
    for (const [name, variant, texts] of [
      [
        "Room / Several agents / Stop · Confirm",
        "dialog-alert-small-default",
        [
          "Stop Atlas?",
          "Atlas stops now and nothing of its answer is posted. What it already did in other tools stays done.",
          "Cancel",
          "Stop",
        ],
      ],
      [
        "Room / Several agents / Stop · Stopping",
        "dialog-alert-small-submitting",
        [
          "Stop Atlas?",
          "Atlas stops now and nothing of its answer is posted. What it already did in other tools stays done.",
          "An action already running in another tool finishes first.",
          "Cancel",
          "Stop",
        ],
      ],
    ]) {
      const dialogs = refsIn(screenNamed(screens, name), "dialog-");
      assert.deepEqual(
        dialogs.map((d) => [d.ref.slice("agora:".length), shownTexts(d)]),
        [[variant, texts]],
        `${drawing}: ${name}`,
      );
    }
  }
});

// fails if: the line of a stop stops saying who stopped which agent and what had been done, or the Room shows any of
// the answer held back, even the part written before the stop (#381; epic #4, P10)
test("381-several-agents lines: a stop says who stopped the agent and what was done, never the answer", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "lines")) {
    for (const [name, line] of [
      ["Room / Several agents / Stopped · After an action", ["Ana Souza stopped Atlas.", "Created an issue in Linear"]],
      [
        "Room / Several agents / Stopped · Nothing done",
        ["Ana Souza stopped Atlas.", "Nothing had been done in other tools."],
      ],
    ]) {
      const screen = screenNamed(screens, name);
      const conversation = framed(screen, "Conversation");
      assert.deepEqual(
        refsIn(conversation, "system-line-stopped").map((n) => shownTexts(n)),
        [line],
        `${drawing}: ${name}`,
      );
      assert.deepEqual(refsIn(screen, "message-agent-"), [], `${drawing}: ${name}`);
      assert.deepEqual(refsIn(screen, "working-line-"), [], `${drawing}: ${name}`);
      assert.deepEqual(
        mentionLabels(requestIn(screen, "open an issue for the drop-off")),
        ["@Atlas"],
        `${drawing}: ${name}`,
      );
    }
    const removed = screenNamed(screens, "Room / Several agents / Removed from queue");
    assert.deepEqual(
      refsIn(framed(removed, "Conversation"), "system-line-removed-from-queue").map((n) => shownTexts(n)),
      [["Ana Souza removed the request to Atlas from the queue."]],
      drawing,
    );
    assert.deepEqual(mentionLabels(requestIn(removed, "draft the review agenda")), ["@Atlas"], drawing);
    assert.deepEqual(
      mentionLabels(requestIn(removed, "summarize the launch risks")),
      ["@Atlas", ["working-member", ["Working", "·", "Stop"]]],
      drawing,
    );
  }
});

// fails if: an answer that came after other messages stops pointing to its request with how many came in between, or
// the click stops taking the reader to the request (#381; epic #4, P11)
test("381-several-agents lines: an answer points to its request and how many messages came after it", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "lines")) {
    const screen = screenNamed(screens, "Room / Several agents / Answer · 4 newer messages");
    const log = shownChildren(framed(screen, "Conversation"));
    const request = log.findIndex((n) => n.type === "ref" && shownTexts(n).includes("summarize the launch risks"));
    const answer = log.findIndex((n) => n.name === "Answer");
    assert.equal(answer - request - 1, 4, drawing);
    assert.ok(
      log.slice(request + 1, answer).every((n) => n.ref?.startsWith("agora:message-")),
      drawing,
    );
    assert.deepEqual(
      refsIn(log[answer], "reply-quote").map((n) => [n.ref, shownTexts(n)]),
      [["agora:reply-quote-newer", ["Ana Souza", "summarize the launch risks", "· 4 newer messages"]]],
      drawing,
    );
    const went = screenNamed(screens, "Room / Several agents / Answer · Went to the request");
    const highlight = framed(went, "Highlight");
    assert.equal(highlight.fill, "$agora:color/accent", drawing);
    requestIn(highlight, "summarize the launch risks");
  }
});

// fails if: a message the Room refuses for too many agents or a full queue loses its draft or stops saying why, in
// the words of epic #4 (#381; P1)
test("381-several-agents composer: a refused message keeps its draft and says why", (t) => {
  for (const [drawing, screens] of bothDrawings(t, "381-several-agents", "composer")) {
    for (const [name, note, draft] of [
      [
        "Room / Several agents / Composer · Too many agents",
        "Mention up to 3 agents in one message.",
        ["@Analista", "@Redator", "@Atlas", "@Scribe", "compare the launch numbers"],
      ],
      [
        "Room / Several agents / Composer · Queue full",
        "Atlas already has 5 requests waiting here. Try again when one finishes.",
        ["@Atlas", "draft the release notes"],
      ],
    ]) {
      const screen = screenNamed(screens, name);
      const composer = refsIn(screen, "composer-with-mention-button");
      assert.equal(composer.length, 1, `${drawing}: ${name}`);
      assert.equal(composer[0].stroke, "$agora:color/destructive", `${drawing}: ${name}`);
      assert.deepEqual(shownTexts(composer[0]).slice(0, draft.length), draft, `${drawing}: ${name}`);
      const notes = nodesIn(screen).filter((n) => n.type === "text" && n.name === "Note");
      assert.deepEqual(
        notes.map((n) => [n.content, n.fill]),
        [[note, "$agora:color/destructive"]],
        `${drawing}: ${name}`,
      );
    }
  }
});

// The only texts a screen of #381 may show: the Room around it, the sample conversation, the labels, the lines and
// the refusals of epic #4. A sentence of the answer held back by a stop is none of these, so it fails the test below.
const SEVERAL_TEXTS = new Set([
  // the Room: sidebar, header, composer, read-only bar, separators and the names of the sample
  ...["Agora", "Rooms", "general", "launch-plan", "research", "budget-review", "Sign out", "Today", "Agent"],
  ...["Ana Souza", "Bruno Lima", "Carla Dias", "Diego Rocha", "AS", "BL", "CD", "DR", "AT", "AN", "RE"],
  ...["Atlas", "Analista", "Redator", "@Atlas", "@Analista", "@Redator", "@Scribe", "Message launch-plan…"],
  ...["Read-only", "·", "You're reading as a workspace Owner. Join to write and be mentioned.", "Join Room"],
  // the run labels and their gestures
  ...["Queued", "Working", "Waiting for @Analista", "Awaiting approval", "Stop", "Remove from queue"],
  // the working line
  ...["Analista and Redator", "Atlas, Analista and 1 more", "Redator", "is writing…", "is working · 1 waiting"],
  "is working · 5 waiting",
  "are working · Redator is waiting for @Analista",
  // the lines of a stop and of the queue
  ...["Ana Souza stopped Atlas.", "Created an issue in Linear", "Nothing had been done in other tools."],
  "Ana Souza removed the request to Atlas from the queue.",
  // the question before a stop
  ...["Stop Atlas?", "Cancel", "An action already running in another tool finishes first."],
  "Atlas stops now and nothing of its answer is posted. What it already did in other tools stays done.",
  // the answer and its request
  ...["summarize the launch risks", "· 4 newer messages"],
  // the refusals of the composer
  ...["Mention up to 3 agents in one message.", "compare the launch numbers", "draft the release notes"],
  "Atlas already has 5 requests waiting here. Try again when one finishes.",
  // the sample conversation
  ...["pull last week's signup numbers", "and", "write the summary", "then", "open an issue", "check the pricing page"],
  ...["open an issue for the drop-off", "draft the review agenda"],
  "The launch brief is in the doc. Can someone check the risks before Thursday?",
  "Pricing copy is still waiting for legal.",
  "I'll add the support runbook to the brief.",
  "Legal said Friday at the latest.",
  "Then the review moves to Monday.",
  "Three risks remain before the review:\n1. Onboarding drop-off at step 3 is above target.\n2. Pricing copy is not approved yet.\n3. Support has no runbook for the new plan.",
]);

// fails if: a screen of #381, or a library component it places, shows a text that is not one of the Room, of the
// sample or of epic #4, such as a sentence of the answer a stop held back (#381; P10; review 1 of #352)
test("381-several-agents: every text a screen shows is in the closed list of #381", (t) => {
  for (const [drawing, file, screens] of severalScreens(t)) {
    assert.notEqual(screens.length, 0, `${drawing}: ${file} has no screens`);
    for (const screen of screens) {
      assert.deepEqual(
        screenTexts(screen).filter((text) => !SEVERAL_TEXTS.has(text)),
        [],
        `${drawing}: ${screen.name}`,
      );
    }
  }
});

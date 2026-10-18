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
for (const line of readFileSync(0, "utf8").split("\\n")) {
  if (!line.startsWith("execute(")) continue;
  const { input } = JSON.parse(line.slice("execute(".length, -1));
  runInNewContext(input, { document: "document", Insert, Replace, Get: () => [], Print: () => {}, Export: () => {} });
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
const screenNamed = (screens, name) => {
  const screen = screens.find((n) => n.name === `${name} · pending founder approval`);
  assert.ok(screen, `no screen ${name}`);
  return screen;
};
const nodesIn = (node) => [
  node,
  ...(node.children ?? []).flatMap(nodesIn),
  ...Object.values(node.descendants ?? {})
    .filter((d) => d.type)
    .flatMap(nodesIn),
];
const framed = (screen, name) => {
  const frame = nodesIn(screen).find((n) => n.type === "frame" && n.name === name);
  assert.ok(frame, `no frame ${name} in ${screen.name}`);
  return frame;
};
const field = (instance, part) => instance.descendants?.[`${instance.ref}-${part}`]?.content;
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
    const dialog = screenNamed(screens, "Library / Collections / Remove refused").children.find(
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

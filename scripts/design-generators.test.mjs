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

// Records the screens a generator target draws, by name, with what each one sends to pen.dev.
const recordedScreens = (t, generator, target) => {
  const root = mkdtempSync(join(tmpdir(), "design-generator-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pen"), RECORDING_PEN);
  chmodSync(join(bin, "pen"), 0o755);
  cpSync(join(design, generator), join(root, "design", generator), { recursive: true });
  cpSync(join(design, "move-pngs.mjs"), join(root, "design/move-pngs.mjs"));
  const commands = join(root, "commands.txt");
  spawnSync(process.execPath, [join(root, "design", generator, "build.mjs"), target], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PEN_COMMANDS: commands },
  });
  return readFileSync(commands, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("execute("))
    .map((line) => JSON.parse(line.slice("execute(".length, -1)));
};

// fails if: no screen shows a Collection that is in Rooms refused on removal, with the Rooms named, a state #241 asks for
test("241-library-collections collections: removing a Collection that is in Rooms is refused and names them", (t) => {
  const screens = recordedScreens(t, "241-library-collections", "collections")
    .filter(({ input }) => input.includes('"refused":"Product docs is in 2 Rooms, so it wasn\'t removed.'))
    .filter(({ input }) => input.includes("Weekly sync") && input.includes("Launch plan"))
    .map(({ description }) => description);
  assert.deepEqual(screens, ["Library / Collections / Remove refused · pending founder approval"]);
});

// fails if: no editor screen lists something picked that was deleted at the source, a state #241 asks for
test("241-library-collections editor: a Collection lists what was deleted at the source, marked", (t) => {
  const screens = recordedScreens(t, "241-library-collections", "editor")
    .filter(({ input }) => input.includes('["missing","Pricing 2025"'))
    .map(({ description }) => description);
  assert.deepEqual(screens, [
    "Library / Collections / Edit collection · Deleted at the source · pending founder approval",
  ]);
});

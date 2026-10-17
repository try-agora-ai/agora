import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../design/spike-pen/", import.meta.url));
const script = join(dir, "check-pen.mjs");

const check = (file) => {
  const result = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  return { status: result.status, findings: result.stdout.split("\n").slice(1).filter(Boolean) };
};

test("passes the screen drawn with library instances and tokens", () => {
  assert.deepEqual(check(join(dir, "room.pen")), { status: 0, findings: [] });
});

test("reports a literal color inside a node that replaces an instance child", () => {
  const { status, findings } = check(join(dir, "fixtures/replacement.pen"));
  assert.equal(status, 1);
  assert.equal(findings.length, 1);
  assert.match(findings[0], /token\/no-literal .*\/Composer\/agora:composer-empty-actions\/Red {2}fill=#ff0000$/);
});

test("applies the component rules to nodes inside a replacement", () => {
  const room = JSON.parse(readFileSync(join(dir, "room.pen"), "utf8"));
  const composer = room.children[0].children[1].children.at(-1);
  assert.equal(composer.id, "T4VUHM");
  composer.descendants["agora:composer-empty-actions"] = {
    type: "frame",
    id: "R1",
    name: "Actions",
    children: [
      { type: "ref", id: "R2", name: "Foreign", ref: "other:button" },
      { type: "frame", id: "R3", name: "Own", reusable: true },
    ],
  };
  room.imports.agora = join(dir, "agora.lib.pen");
  const tmp = mkdtempSync(join(tmpdir(), "check-pen-"));
  try {
    const file = join(tmp, "screen.pen");
    writeFileSync(file, JSON.stringify(room));
    const { status, findings } = check(file);
    assert.equal(status, 1);
    assert.deepEqual(
      findings.map((line) => line.trim().split(/\s{2}/)[0]),
      ["component/from-library", "component/from-library"],
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// fails if: an image fill (a brand file of the repository) counts as a literal color, or a color beside it slips by
test("accepts an image fill and still reports a literal color in the same fill list", () => {
  const room = JSON.parse(readFileSync(join(dir, "room.pen"), "utf8"));
  room.imports.agora = join(dir, "agora.lib.pen");
  room.children[0].children.push(
    { type: "frame", id: "I1", name: "Scene", fill: { type: "image", url: "./scene.webp", mode: "cover" } },
    { type: "frame", id: "I2", name: "Tinted", fill: [{ type: "image", url: "./scene.webp" }, "#202522"] },
  );
  const tmp = mkdtempSync(join(tmpdir(), "check-pen-"));
  try {
    const file = join(tmp, "screen.pen");
    writeFileSync(file, JSON.stringify(room));
    const { status, findings } = check(file);
    assert.equal(status, 1);
    assert.equal(findings.length, 1);
    assert.match(findings[0], /token\/no-literal .*\/Tinted {2}fill=#202522$/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// fails if: a closed Room cannot show an unread mention and a working agent at once (#17 and #176 on the same row)
test("the library's Room item lists every combination of State, Mentioned and Working", () => {
  const lib = JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8"));
  const variants = lib.children
    .filter((n) => n.metadata?.component === "Navigation / Room item")
    .map(({ metadata: { variant } }) => `${variant.State} ${variant.Mentioned} ${variant.Working}`)
    .sort();
  assert.deepEqual(variants, [
    "Default No No",
    "Default No Yes",
    "Default Yes No",
    "Default Yes Yes",
    "Selected No No",
    "Selected No Yes",
    "Selected Yes No",
    "Selected Yes Yes",
  ]);
});

// fails if: a composer state of #93 drawn with the text field focused (composer.tsx has autoFocus and focus-within)
// shows the resting gray border instead of the border and the ring of the app
test("the library draws the composer being written in with the focus border and ring", () => {
  const nodes = new Map();
  const walk = (node) => {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8")));
  const border = (id) => `${nodes.get(id).stroke} ${nodes.get(id).strokeWidth}`;
  assert.deepEqual(
    ["composer-drafting", "composer-near-limit-box", "composer-error-empty-box", "composer-error-too-long-box"].map(
      border,
    ),
    ["$color/ring 2", "$color/ring 2", "$color/destructive 2", "$color/destructive 2"],
  );
});

// fails if: the screens of #93 show the placeholder of the empty composer in the text color, or the composer
// without the focus border and ring the app gives it
test("the composer screens of #93 show the placeholder muted and the composer focused", () => {
  const screens = JSON.parse(
    readFileSync(fileURLToPath(new URL("../design/93-composer/composer.pen", import.meta.url)), "utf8"),
  ).children;
  const composer = (name) =>
    screens.find((s) => s.name === name).children.find((n) => n.ref === "agora:composer-with-mention-button");
  const empty = composer("Room / Composer / Empty");
  assert.equal(
    empty.descendants["agora:composer-with-mention-button-placeholder"].fill,
    "$agora:color/muted-foreground",
  );
  assert.deepEqual(
    ["Room / Composer / Empty", "Room / Mentions / Open", "Room / Mentions / Filtering"].map(
      (name) => `${composer(name).stroke} ${composer(name).strokeWidth}`,
    ),
    ["$agora:color/ring 2", "$agora:color/ring 2", "$agora:color/ring 2"],
  );
});

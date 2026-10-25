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

// fails if: a run label of a request misses a state of epic #4 (P11, P13), or the Owner who only reads the Room has
// no label without the gestures (#381)
test("the library's Run label lists every state of a run beside a mention, for a member and for a reader", () => {
  const lib = JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8"));
  const variants = lib.children
    .filter((n) => n.metadata?.component === "Conversation / Run label")
    .map(({ metadata: { variant } }) => `${variant.State} · ${variant.Viewer}`)
    .sort();
  assert.deepEqual(variants, [
    "Awaiting approval · Member",
    "Awaiting approval · Reader",
    "Queued · Member",
    "Queued · Reader",
    "Waiting · Member",
    "Waiting · Reader",
    "Working · Member",
    "Working · Reader",
  ]);
});

// fails if: a Room of the list cannot show a pending approval beside an unread mention or a working agent, open or
// not (#380; epic #4, P12)
test("the library's Navigation / Item lists every combination of State, Mentioned, Working and Approval", () => {
  const lib = JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8"));
  const variants = lib.children
    .filter((n) => n.metadata?.component === "Navigation / Item")
    .map(({ metadata: { variant } }) => `${variant.State} ${variant.Mentioned} ${variant.Working} ${variant.Approval}`)
    .sort();
  assert.deepEqual(variants, [
    "Active No No No",
    "Active No No Yes",
    "Active No Yes No",
    "Active No Yes Yes",
    "Active Yes No No",
    "Active Yes No Yes",
    "Active Yes Yes No",
    "Active Yes Yes Yes",
    "Default No No No",
    "Default No No Yes",
    "Default No Yes No",
    "Default No Yes Yes",
    "Default Yes No No",
    "Default Yes No Yes",
    "Default Yes Yes No",
    "Default Yes Yes Yes",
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

// fails if: an agent piece of the library draws the agent with the person avatar, while the app gives it the agent
// avatar (avatar.tsx, Kind=Agent, #213; #217)
test("the library's agent pieces use the agent avatar and the person mention option the person avatar", () => {
  const lib = JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8"));
  const avatars = {};
  const walk = (node) => {
    if (node.name === "Avatar" && node.type === "ref") avatars[node.id] = node.ref;
    for (const child of node.children ?? []) walk(child);
  };
  for (const node of lib.children) {
    if (/^(mention-option|agent-catalog-row|agent-profile|agent-row)-/.test(node.id)) walk(node);
  }
  assert.deepEqual(avatars, {
    "mention-option-agent-default-avatar": "avatar-agent",
    "mention-option-agent-active-avatar": "avatar-agent",
    "mention-option-person-default-avatar": "avatar-person",
    "mention-option-person-active-avatar": "avatar-person",
    "agent-catalog-row-workspace-default-avatar": "avatar-agent",
    "agent-catalog-row-workspace-active-avatar": "avatar-agent",
    "agent-catalog-row-archived-default-avatar": "avatar-agent",
    "agent-profile-workspace-avatar": "avatar-agent",
    "agent-profile-archived-avatar": "avatar-agent",
    "agent-row-default-avatar": "avatar-agent",
    "agent-row-active-avatar": "avatar-agent",
    "agent-row-default-description-avatar": "avatar-agent",
    "agent-row-active-description-avatar": "avatar-agent",
  });
});

// fails if: an override of an instance names a node its component does not have (an initials override still aimed at
// the person avatar after the piece moved to the agent avatar), so pen.dev drops it and the screen shows the default
const unresolvedOverrides = (doc, components, prefix) => {
  const subtree = (node, ids = new Map()) => {
    ids.set(node.id, node);
    for (const child of node.children ?? []) subtree(child, ids);
    return ids;
  };
  const resolves = (componentId, path) => {
    let node = components.get(componentId);
    for (const segment of path) {
      const found = node && subtree(node).get(segment.startsWith(prefix) ? segment.slice(prefix.length) : segment);
      if (!found) return false;
      node = found.type === "ref" ? components.get(found.ref.replace(prefix, "")) : found;
    }
    return true;
  };
  const found = [];
  const visit = (node) => {
    if (node.type === "ref") {
      for (const key of Object.keys(node.descendants ?? {})) {
        if (!resolves(node.ref.replace(prefix, ""), key.split("/"))) found.push(`${node.ref} ${key}`);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  for (const node of doc.children) visit(node);
  return found;
};

test("every override in the library and in the screens with agent pieces names a node of its component", () => {
  const lib = JSON.parse(readFileSync(join(dir, "agora.lib.pen"), "utf8"));
  const components = new Map(lib.children.map((node) => [node.id, node]));
  const screens = [
    "17-agents/add-agent.pen",
    "17-agents/members-agents.pen",
    "17-agents/mentions.pen",
    "93-composer/composer.pen",
    "176-agent-working/proposals.pen",
    "178-agents-library/catalog.pen",
    "178-agents-library/form.pen",
    "178-agents-library/profile.pen",
    "379-tools/tools.pen",
    "379-tools/add.pen",
    "379-tools/page.pen",
    "379-tools/agent.pen",
  ];
  const found = [
    ...unresolvedOverrides(lib, components, ""),
    ...screens.flatMap((screen) =>
      unresolvedOverrides(
        JSON.parse(readFileSync(fileURLToPath(new URL(`../design/${screen}`, import.meta.url)), "utf8")),
        components,
        "agora:",
      ).map((line) => `${screen} ${line}`),
    ),
  ];
  assert.deepEqual(found, []);
});

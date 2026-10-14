import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allowedToolsOf, checkSkills, findInvisibleCharacters, findShellInjections } from "./check-skills.mjs";

const script = fileURLToPath(new URL("./check-skills.mjs", import.meta.url));
const skillMd = (name, extra = "") => `---\nname: ${name}\ndescription: A skill.\n${extra}---\n\n# ${name}\n`;

/** A repository with one skill of ours and one installed skill (listed in skills-lock.json), both passing. */
function fixture(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "check-skills-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const all = {
    ".agents/skills/README.md": "# Skills\n",
    ".agents/skills/ours/SKILL.md": skillMd("ours"),
    ".agents/skills/theirs/SKILL.md": skillMd("theirs"),
    ".agents/skills/theirs/assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
    "skills-lock.json": JSON.stringify({ version: 1, skills: { theirs: { source: "vendor/skills" } } }),
    "biome.json": JSON.stringify({ files: { includes: ["**", "!.agents/skills/theirs"] } }),
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("a repository with our skills and an installed skill, both clean, has no problem", (t) => {
  assert.deepEqual(checkSkills(fixture(t)), []);
});

test("invisible Unicode is found with its line, column and code point", () => {
  assert.deepEqual(findInvisibleCharacters("plain text\nwith an emoji ⚠️ and — dashes\n"), []);
  assert.deepEqual(findInvisibleCharacters("ab\nc\u{E0041}d"), [{ line: 2, column: 2, codePoint: "U+E0041" }]);
  for (const hidden of ["‮", "⁦", "⁩", "‎", "‏", "؜", "​", "‍", "⁠"]) {
    assert.equal(findInvisibleCharacters(`a${hidden}b`).length, 1, hidden.codePointAt(0).toString(16));
  }
  // A byte order mark is only accepted as the first character of the file.
  assert.deepEqual(findInvisibleCharacters("﻿text"), []);
  assert.equal(findInvisibleCharacters("te﻿xt").length, 1);
});

// fails if: hidden instructions pass in a skill, ours or installed
test("an invisible character fails in our skills and in an installed skill", (t) => {
  const ours = checkSkills(fixture(t, { ".agents/skills/ours/references/x.md": "do\u{E0049}t\n" }));
  assert.equal(ours.length, 1);
  assert.match(ours[0], /\.agents\/skills\/ours\/references\/x\.md:1:3: invisible character U\+E0049/);

  const theirs = checkSkills(fixture(t, { ".agents/skills/theirs/references/b.md": "left‮right\n" }));
  assert.equal(theirs.length, 1);
  assert.match(theirs[0], /theirs\/references\/b\.md:1:5: invisible character U\+202E/);
});

// fails if: a NUL byte makes tools skip a text file, hiding what comes with it
test("a NUL byte outside an image fails, and does not hide the rest of the file", (t) => {
  const ours = checkSkills(fixture(t, { ".agents/skills/ours/references/x.md": "a\0\nleft‮right\n" }));
  assert.equal(ours.length, 2);
  assert.match(ours[0], /ours\/references\/x\.md:1: NUL byte/);
  assert.match(ours[1], /x\.md:2:5: invisible character U\+202E/);

  const theirs = checkSkills(fixture(t, { ".agents/skills/theirs/scripts/run.mjs": "export {};\n\nlet a;\0\n" }));
  assert.equal(theirs.length, 1);
  assert.match(theirs[0], /theirs\/scripts\/run\.mjs:3: NUL byte/);
});

test("allowed-tools is read from the frontmatter, inline or as a list", () => {
  assert.equal(allowedToolsOf(skillMd("x")), "");
  assert.equal(allowedToolsOf(skillMd("x", "allowed-tools: Bash(pnpm exec x *), Read\n")), "Bash(pnpm exec x *), Read");
  assert.equal(
    allowedToolsOf(skillMd("x", "allowed-tools:\n  - Bash(npx x@latest *)\n  - Read\nlicense: MIT\n")),
    "- Bash(npx x@latest *)\n- Read",
  );
  // A YAML list may also start at column 0.
  assert.equal(
    allowedToolsOf(skillMd("x", "allowed-tools:\n- Bash(npx x@latest *)\n- Read\nlicense: MIT\n")),
    "- Bash(npx x@latest *)\n- Read",
  );
  // Only the frontmatter counts: the same text in the body is documentation.
  assert.equal(allowedToolsOf(`${skillMd("x")}\nallowed-tools: Bash(npx x@latest *)\n`), "");
});

test("shell injections are found inline and in a fenced block, and code that only looks like one is not", () => {
  assert.deepEqual(findShellInjections("a\n!`git status`\nb"), [{ line: 2, command: "git status" }]);
  assert.deepEqual(findShellInjections("text\n```!\nnode --version\nnpm --version\n```\n"), [
    { line: 2, command: "node --version\nnpm --version" },
  ]);
  for (const line of [
    "  return `Hello, Ada Lovelace!`;",
    "Run `npx ts-node client.ts`. Should output: `Result: Hello, Ada Lovelace!`.",
    "| `command.tsx`       | `h-8!` (input group)             |",
  ]) {
    assert.deepEqual(findShellInjections(line), [], line);
  }
});

// fails if: one of our skills runs a command at load time, or pre-approves whatever version is published that day
test("our skills run nothing at load time and pre-approve no moving version", (t) => {
  const injection = checkSkills(fixture(t, { ".agents/skills/ours/SKILL.md": `${skillMd("ours")}\n!\`ls\`\n` }));
  assert.equal(injection.length, 1);
  assert.match(injection[0], /ours\/SKILL\.md:8: shell injection `ls`/);

  const moving = checkSkills(
    fixture(t, { ".agents/skills/ours/SKILL.md": skillMd("ours", "allowed-tools: Bash(npx shadcn@latest *)\n") }),
  );
  assert.equal(moving.length, 1);
  assert.match(moving[0], /ours\/SKILL\.md: allowed-tools pre-approves a moving version/);
});

// fails if: the check blocks an installed skill for the commands the founder accepted as they come (2026-10-14)
test("an installed skill keeps its load-time command and its allowed-tools as they come", (t) => {
  const shadcnLike = `${skillMd("theirs", "allowed-tools: Bash(npx shadcn@latest *)\n")}\n!\`npx shadcn@latest info --json\`\n`;
  assert.deepEqual(checkSkills(fixture(t, { ".agents/skills/theirs/SKILL.md": shadcnLike })), []);
});

// fails if: skills-lock.json names a skill whose folder is gone, and the agents silently lose it
test("a skill in skills-lock.json without its folder fails", (t) => {
  const lock = JSON.stringify({ version: 1, skills: { theirs: {}, gone: {} } });
  const biome = JSON.stringify({ files: { includes: ["**", "!.agents/skills/theirs", "!.agents/skills/gone"] } });
  const problems = checkSkills(fixture(t, { "skills-lock.json": lock, "biome.json": biome }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /\.agents\/skills\/gone: listed in skills-lock\.json, but there is no SKILL\.md there/);

  const emptied = checkSkills(
    fixture(t, { "skills-lock.json": lock, "biome.json": biome, ".agents/skills/gone/README.md": "# Gone\n" }),
  );
  assert.equal(emptied.length, 1);
  assert.match(emptied[0], /\.agents\/skills\/gone: listed in skills-lock\.json/);
});

test("the repository itself passes, and the command exits with 1 on a problem", (t) => {
  const clean = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const broken = fixture(t, { ".agents/skills/ours/references/x.md": "left‮right\n" });
  const result = spawnSync(process.execPath, [script, broken], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invisible character U\+202E/);
});

// fails if: an installed skill is linted by Biome, or the exclusion also hides code of our own skills
test("every installed skill, and only an installed skill, is excluded from Biome", (t) => {
  const missing = checkSkills(fixture(t, { "biome.json": JSON.stringify({ files: { includes: ["**"] } }) }));
  assert.equal(missing.length, 1);
  assert.match(missing[0], /biome\.json: add "!\.agents\/skills\/theirs" to files\.includes/);

  const ours = checkSkills(
    fixture(t, {
      "biome.json": JSON.stringify({ files: { includes: ["**", "!.agents/skills/theirs", "!.agents/skills/ours"] } }),
    }),
  );
  assert.equal(ours.length, 1);
  assert.match(ours[0], /biome\.json: "!\.agents\/skills\/ours" excludes a skill that is not installed/);
});

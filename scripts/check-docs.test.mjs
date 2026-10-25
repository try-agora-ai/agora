import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkDocs } from "./check-docs.mjs";

const script = fileURLToPath(new URL("./check-docs.mjs", import.meta.url));

/** A repository whose pointers and three indexes all agree; each test breaks one thing. */
function fixture(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "check-docs-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const all = {
    "package.json": JSON.stringify({
      scripts: { verify: "x", "check:docs": "x" },
      workspaces: { packages: ["apps/*"] },
    }),
    "apps/api/package.json": JSON.stringify({ scripts: { "histories:record": "x" } }),
    "node_modules/.bin/biome": "",
    "AGENTS.md":
      "# Agents\n\nRun `bun run verify`. The map is [here](docs/README.md); load the skill `ours` (ADR-0001).\n",
    "docs/README.md": [
      "# Map",
      "",
      "| What | Where |",
      "| --- | --- |",
      "| Terms | [`docs/GLOSSARY.md`](GLOSSARY.md) |",
      "| Decisions | [`docs/adr/`](adr/README.md) |",
      "| Skill settings | [`docs/agents/`](agents/domain.md), [`issue-tracker.md`](agents/issue-tracker.md) |",
      "",
    ].join("\n"),
    "docs/GLOSSARY.md": "# Glossary\n\nSee [the map](README.md#map).\n",
    "docs/agents/domain.md": "# Domain\n",
    "docs/agents/issue-tracker.md":
      "# Issues\n\n```sh\nbun run --filter <pacote> test <arquivo>\nbun run biome check --write .\n```\n",
    "docs/adr/README.md":
      "# ADR\n\nFormat: [`0000-modelo.md`](0000-modelo.md).\n\n| Nº | Decision |\n| --- | --- |\n| [0001](0001-first.md) | First |\n",
    "docs/adr/0000-modelo.md": "# ADR-NNNN: title\n",
    "docs/adr/0001-first.md": "# ADR-0001: First\n\nRecord with `bun run histories:record`.\n",
    ".agents/skills/README.md":
      "# Skills\n\n| Skill | When |\n| --- | --- |\n| `ours` | Always. |\n| `theirs` | Sometimes. |\n",
    ".agents/skills/ours/SKILL.md": "---\nname: ours\n---\n\n# Ours\n\nDetails in [references](references/more.md).\n",
    ".agents/skills/ours/references/more.md": "# More\n",
    ".agents/skills/theirs/SKILL.md":
      "# Theirs\n\nA [broken link](nowhere.md), `bun run nothing` and the skill `ghost`.\n",
    "skills-lock.json": JSON.stringify({ version: 1, skills: { theirs: {} } }),
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("a repository whose pointers and indexes agree has no problem", (t) => {
  assert.deepEqual(checkDocs(fixture(t)), []);
});

// fails if: an AGENTS.md sends agents to a file that is gone
test("a relative link to a file that does not exist fails with the line and the target", (t) => {
  const problems = checkDocs(fixture(t, { "AGENTS.md": "# Agents\n\nSee [review](docs/REVIEW.md).\n" }));
  assert.deepEqual(problems, ['AGENTS.md:3: link to "docs/REVIEW.md", which does not exist.']);
});

test("a link inside inline code or a code block is text, and an external link is not followed", (t) => {
  const agents =
    "# Agents\n\n`[a](gone.md)` and [site](https://example.com) and [top](#agents).\n\n```md\n[b](gone.md)\n```\n";
  assert.deepEqual(checkDocs(fixture(t, { "AGENTS.md": agents })), []);
});

// fails if: a document tells agents to run a script that no package.json has
test("a bun run script that does not exist fails, and a workspace script or a binary passes", (t) => {
  const problems = checkDocs(fixture(t, { "docs/agents/domain.md": "# Domain\n\nRun `bun run check:gone`.\n" }));
  assert.deepEqual(problems, [
    'docs/agents/domain.md:3: "bun run check:gone" names no script of a package.json nor a binary in node_modules/.bin.',
  ]);
});

// fails if: a document sends agents to a skill that is not in .agents/skills
test("a skill that does not exist fails", (t) => {
  const problems = checkDocs(fixture(t, { "AGENTS.md": "# Agents\n\nLoad the skills `ours` and `ghost`.\n" }));
  assert.deepEqual(problems, ['AGENTS.md:3: skill "ghost" has no folder in .agents/skills.']);
});

// fails if: a document cites a decision that has no ADR
test("an ADR that does not exist fails", (t) => {
  const problems = checkDocs(fixture(t, { ".agents/skills/ours/references/more.md": "# More\n\nSee ADR-0042.\n" }));
  assert.deepEqual(problems, [".agents/skills/ours/references/more.md:3: ADR-0042 has no file in docs/adr."]);
});

// fails if: a document in docs/ is out of the map, so nobody finds it
test("a document of docs/ outside the map fails, and a map entry that does not exist fails", (t) => {
  assert.deepEqual(checkDocs(fixture(t, { "docs/staging.md": "# Staging\n" })), [
    "docs/staging.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);

  const map =
    "# Map\n\n| [`docs/GLOSSARY.md`](GLOSSARY.md) | [`docs/adr/`](adr/README.md) | [`docs/agents/`](agents/domain.md) [x](agents/issue-tracker.md) | [`docs/cloud.md`](cloud.md) |\n";
  assert.deepEqual(checkDocs(fixture(t, { "docs/README.md": map })), [
    'docs/README.md:3: link to "docs/cloud.md", which does not exist.',
  ]);
});

// fails if: the map entry of a folder lets every document of that folder out of the map
test("a document of a folder the map names is out of the map unless the folder's README, linked from the map, links to it", (t) => {
  assert.deepEqual(checkDocs(fixture(t, { "docs/agents/review.md": "# Review\n" })), [
    "docs/agents/review.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);

  assert.deepEqual(checkDocs(fixture(t, { "docs/adr/notes.md": "# Notes\n" })), [
    "docs/adr/notes.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);
});

// fails if: a link written as [text](<path>) is not followed
test("a link whose target is between angle brackets is checked like any other", (t) => {
  const agents = "# Agents\n\nSee [review](<docs/NAO-EXISTE.md>) and [terms](<docs/GLOSSARY.md>).\n";
  assert.deepEqual(checkDocs(fixture(t, { "AGENTS.md": agents })), [
    'AGENTS.md:3: link to "docs/NAO-EXISTE.md", which does not exist.',
  ]);
});

// fails if: a folder with the name of the script is taken for the script
test("a bun run whose name is only a folder of the repository fails", (t) => {
  const problems = checkDocs(fixture(t, { "AGENTS.md": "# Agents\n\nRun `bun run docs`.\n" }));
  assert.deepEqual(problems, [
    'AGENTS.md:3: "bun run docs" names no script of a package.json nor a binary in node_modules/.bin.',
  ]);
});

// fails if: an ADR is missing from the index, or the index lists one that is gone
test("an ADR outside the index fails, and an index row without its ADR fails", (t) => {
  assert.deepEqual(checkDocs(fixture(t, { "docs/adr/0002-second.md": "# ADR-0002: Second\n" })), [
    "docs/adr/0002-second.md: not in the index of docs/adr/README.md. Add its row.",
  ]);

  const index =
    "# ADR\n\nFormat: [`0000-modelo.md`](0000-modelo.md).\n\n| Nº | Decision |\n| --- | --- |\n| [0001](0001-first.md) | First |\n| [0003](0003-third.md) | Third |\n";
  assert.deepEqual(checkDocs(fixture(t, { "docs/adr/README.md": index })), [
    'docs/adr/README.md:8: link to "docs/adr/0003-third.md", which does not exist.',
  ]);
});

// fails if: two ADRs merged at the same time keep the same number, and ADR-NNNN no longer names one decision
test("two ADRs with the same number fail, naming both files", (t) => {
  const index =
    "# ADR\n\nFormat: [`0000-modelo.md`](0000-modelo.md).\n\n| Nº | Decision |\n| --- | --- |\n| [0001](0001-first.md) | First |\n| [0001](0001-other.md) | Other |\n";
  const root = fixture(t, { "docs/adr/0001-other.md": "# ADR-0001: Other\n", "docs/adr/README.md": index });
  assert.deepEqual(checkDocs(root), [
    "docs/adr: ADR-0001 is the number of docs/adr/0001-first.md and of docs/adr/0001-other.md. Give the newer one the next free number.",
  ]);
});

// fails if: without an ADR index, a numbered ADR is in neither the map nor an index and still passes
test("without the ADR index, every ADR is held to the map, and a map link to the missing index fails", (t) => {
  const map =
    "# Map\n\n| Terms | [`docs/GLOSSARY.md`](GLOSSARY.md) |\n| Skill settings | [`docs/agents/`](agents/domain.md), [`issue-tracker.md`](agents/issue-tracker.md) |\n";
  const root = fixture(t, { "docs/README.md": map, "docs/adr/0040-orphan.md": "# ADR-0040: Orphan\n" });
  rmSync(join(root, "docs/adr/README.md"));
  assert.deepEqual(checkDocs(root), [
    "docs/adr/0000-modelo.md: not in the map of docs/README.md. Add a row that links to it.",
    "docs/adr/0001-first.md: not in the map of docs/README.md. Add a row that links to it.",
    "docs/adr/0040-orphan.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);

  const linksTheIndex = fixture(t);
  rmSync(join(linksTheIndex, "docs/adr/README.md"));
  assert.deepEqual(checkDocs(linksTheIndex), [
    'docs/README.md:6: link to "docs/adr/README.md", which does not exist.',
    "docs/adr/0000-modelo.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);
});

// fails if: an ADR index that the map does not link still lets the ADRs out of the map
test("with an ADR index the map does not link, every ADR is held to the map", (t) => {
  const map =
    "# Map\n\n| Terms | [`docs/GLOSSARY.md`](GLOSSARY.md) |\n| Skill settings | [`docs/agents/`](agents/domain.md), [`issue-tracker.md`](agents/issue-tracker.md) |\n";
  assert.deepEqual(checkDocs(fixture(t, { "docs/README.md": map })), [
    "docs/adr/0000-modelo.md: not in the map of docs/README.md. Add a row that links to it.",
    "docs/adr/0001-first.md: not in the map of docs/README.md. Add a row that links to it.",
    "docs/adr/README.md: not in the map of docs/README.md. Add a row that links to it.",
  ]);
});

// fails if: a skill folder is missing from the catalog, or the catalog lists a skill that is gone
test("a skill outside the catalog fails, and a catalog row without its folder fails", (t) => {
  assert.deepEqual(checkDocs(fixture(t, { ".agents/skills/extra/SKILL.md": "# Extra\n" })), [
    ".agents/skills/extra: not in the catalog of .agents/skills/README.md. Add its row.",
  ]);

  const catalog =
    "# Skills\n\n| Skill | When |\n| --- | --- |\n| `ours` | Always. |\n| `theirs` | Sometimes. |\n| `gone` | Never. |\n";
  assert.deepEqual(checkDocs(fixture(t, { ".agents/skills/README.md": catalog })), [
    '.agents/skills/README.md:7: skill "gone" has no folder in .agents/skills.',
  ]);
});

test("the repository itself passes, and the command exits with 1 on a problem", (t) => {
  const clean = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const broken = fixture(t, { "AGENTS.md": "# Agents\n\nSee [review](docs/REVIEW.md).\n" });
  const result = spawnSync(process.execPath, [script, broken], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /AGENTS\.md:3: link to "docs\/REVIEW\.md", which does not exist/);
});

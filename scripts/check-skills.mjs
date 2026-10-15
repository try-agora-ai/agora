// Checks every skill in `.agents/skills/` for content a reviewer cannot see: invisible Unicode characters,
// which can carry instructions, and NUL bytes outside images, which make tools treat a text file as binary
// and skip it. Our own skills must also run nothing at load time and pre-approve no moving version.
// The installed skills (`skills-lock.json`) keep their commands and `allowed-tools` as they come: the
// founder accepted them so (2026-10-14), and each update arrives in a pull request.
//
// Usage: `node scripts/check-skills.mjs [root]`, as `bun run check:skills` in `bun run verify` and CI.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_FILE, readInstalledSkills, SKILLS_DIR } from "./installed-skills.mjs";

// Characters that render as nothing: the Unicode tag block, the variation selectors supplement,
// bidirectional controls and zero-width characters. The emoji variation selector (U+FE0F) is left out:
// skills use it in ordinary emoji.
const INVISIBLE = /[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]|[‪-‮⁦-⁩​-‏⁠-⁤؜᠎]|(?<!^)﻿/gu;
/** A dist-tag instead of a version: the command runs whatever is published that day. */
const MOVING_VERSION = /@(latest|next|canary|beta|alpha|nightly)\b/;
const INLINE_INJECTION = /!`([^`\n]+)`/g;
const INJECTION_FENCE = /^\s*(`{3,}|~{3,})!/;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

/** @returns {{ line: number, column: number, codePoint: string }[]} */
export function findInvisibleCharacters(text) {
  return [...text.matchAll(INVISIBLE)].map((match) => {
    const before = text.slice(0, match.index);
    const lineStart = before.lastIndexOf("\n") + 1;
    return {
      line: before.split("\n").length,
      column: [...before.slice(lineStart)].length + 1,
      codePoint: `U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`,
    };
  });
}

/** The value of `allowed-tools` in the frontmatter of a SKILL.md, inline or as a YAML list; `""` without one. */
export function allowedToolsOf(markdown) {
  const lines = markdown.split("\n");
  if (lines[0]?.trim() !== "---") return "";
  const end = lines.indexOf("---", 1);
  const frontmatter = lines.slice(1, end === -1 ? lines.length : end);
  const start = frontmatter.findIndex((line) => /^allowed-tools\s*:/.test(line));
  if (start === -1) return "";
  const value = [frontmatter[start].replace(/^allowed-tools\s*:/, "").trim()];
  for (const line of frontmatter.slice(start + 1)) {
    if (/^\S/.test(line) && !line.startsWith("- ")) break; // the next key; a list item may start at column 0
    value.push(line.trim());
  }
  return value.filter(Boolean).join("\n");
}

/**
 * The commands a skill runs when it is loaded: `` !`command` `` anywhere in a line, and a fenced block opened
 * with ```` ```! ````. Looser than the loader on purpose: what merely looks like an injection counts too.
 *
 * @returns {{ line: number, command: string }[]}
 */
export function findShellInjections(markdown) {
  const found = [];
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const fence = INJECTION_FENCE.exec(lines[index]);
    if (fence) {
      const close = lines.findIndex((line, at) => at > index && line.trim().startsWith(fence[1]));
      const last = close === -1 ? lines.length : close;
      found.push({ line: index + 1, command: lines.slice(index + 1, last).join("\n") });
      index = last;
      continue;
    }
    for (const match of lines[index].matchAll(INLINE_INJECTION)) found.push({ line: index + 1, command: match[1] });
  }
  return found;
}

/** Every file under `dir`, with `path` relative to it, in path order. */
function readTree(dir, prefix = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...readTree(join(dir, entry.name), path));
    else if (entry.isFile()) files.push({ path, content: readFileSync(join(dir, entry.name)) });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function fileProblems(where, path, content, installed) {
  const problems = [];
  const nul = content.indexOf(0);
  if (nul !== -1 && !IMAGE_EXTENSIONS.has(extname(path).toLowerCase())) {
    const line = content.subarray(0, nul).toString("utf8").split("\n").length;
    problems.push(
      `${where}:${line}: NUL byte in a file that is not an image. It makes tools skip the file: remove it.`,
    );
  }
  const text = content.toString("utf8");
  for (const { line, column, codePoint } of findInvisibleCharacters(text)) {
    problems.push(`${where}:${line}:${column}: invisible character ${codePoint}. It can hide instructions: remove it.`);
  }
  if (installed) return problems;
  if (basename(path) === "SKILL.md" && MOVING_VERSION.test(allowedToolsOf(text))) {
    problems.push(
      `${where}: allowed-tools pre-approves a moving version (${allowedToolsOf(text).replaceAll("\n", " ")}). ` +
        "Pre-approve the command that runs the version locked in bun.lock instead.",
    );
  }
  if (path.endsWith(".md")) {
    for (const { line, command } of findShellInjections(text)) {
      problems.push(
        `${where}:${line}: shell injection \`${command}\`. Our skills run nothing at load time: remove it.`,
      );
    }
  }
  return problems;
}

/** One message per problem in the skills of the repository at `root`. */
export function checkSkills(root) {
  const installed = readInstalledSkills(root);
  const problems = [];
  const folders = readdirSync(join(root, SKILLS_DIR), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const name of installed) {
    if (!existsSync(join(root, SKILLS_DIR, name, "SKILL.md"))) {
      problems.push(
        `${SKILLS_DIR}/${name}: listed in ${LOCK_FILE}, but there is no SKILL.md there. ` +
          `Reinstall it with \`npx skills experimental_install\` or remove it with \`npx skills remove ${name}\`.`,
      );
    }
  }
  // Biome lints our code but not third-party code: one exclusion per installed skill, and none for ours.
  const biomeIncludes = JSON.parse(readFileSync(join(root, "biome.json"), "utf8")).files?.includes ?? [];
  for (const name of installed) {
    if (!biomeIncludes.includes(`!${SKILLS_DIR}/${name}`)) {
      problems.push(`biome.json: add "!${SKILLS_DIR}/${name}" to files.includes: an installed skill is not linted.`);
    }
  }
  for (const entry of biomeIncludes.filter((item) => item.startsWith(`!${SKILLS_DIR}`))) {
    if (!installed.some((name) => entry === `!${SKILLS_DIR}/${name}`)) {
      problems.push(`biome.json: "${entry}" excludes a skill that is not installed: our skills are linted, remove it.`);
    }
  }
  for (const folder of folders) {
    const dir = `${SKILLS_DIR}/${folder.name}`;
    for (const { path, content } of readTree(join(root, dir))) {
      problems.push(...fileProblems(`${dir}/${path}`, path, content, installed.includes(folder.name)));
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));
  const problems = checkSkills(root);
  for (const problem of problems) console.error(problem);
  console.log(`check:skills: ${problems.length} problem(s)`);
  if (problems.length > 0) process.exit(1);
}

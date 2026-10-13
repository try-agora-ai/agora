// Vendor skills: skills written by the makers of the libraries we use, copied into `.agents/skills/<name>/`
// at a reviewed commit and recorded in `.agents/skills/vendor.lock.json` (ADR-0018). They are third-party
// text: nobody edits them by hand, and the only local changes are the `patches` the lock lists.
//
// Usage:
//   node scripts/vendor-skills.mjs check
//     No network. Runs in `pnpm verify` and in CI, as `pnpm check:skills`. Fails when a locked folder
//     differs from its hash, when `.agents/skills/` has a folder that is neither ours nor locked, and when
//     any skill carries an invisible Unicode character, a moving version in `allowed-tools`, or a shell
//     injection that the lock does not list.
//   node scripts/vendor-skills.mjs outdated [--dry-run]
//     Network. Runs weekly (`.github/workflows/vendor-skills.yml`), as `pnpm skills:outdated`. Opens, or
//     updates, ONE issue with the skills whose copied paths changed upstream and the reviews older than
//     90 days. It updates no skill. Needs GITHUB_TOKEN and GITHUB_REPOSITORY, except with `--dry-run`.
//   node scripts/vendor-skills.mjs vendor <name> --commit <full-sha>
//     Network, by hand, as `pnpm skills:vendor`. Downloads the upstream repository at the commit, copies the
//     `paths` of the lock entry, reapplies its `patches` and rewrites the entry. When the content changes it
//     blanks `reviewedAt` and `reviewedBy`: the check fails until someone reviews the diff and signs it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoRoot } from "./pr-context.mjs";

export const SKILLS_DIR = ".agents/skills";
export const LOCK_FILE = `${SKILLS_DIR}/vendor.lock.json`;
export const MAX_REVIEW_AGE_DAYS = 90;
export const ISSUE_TITLE = "Skills de fornecedores: mudança no fornecedor ou revisão vencida";
export const ISSUE_LABEL = "housekeeping";
const DAY_MS = 24 * 60 * 60 * 1000;

// Characters that render as nothing and can carry instructions a reviewer does not see: the Unicode tag
// block, the variation selectors supplement, bidirectional controls and zero-width characters. The emoji
// variation selector (U+FE0F) is left out: the vendor skills use it in ordinary emoji.
const INVISIBLE =
  /[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]|[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2060-\u2064\u061C\u180E]|(?<!^)\uFEFF/gu;
/** A dist-tag instead of a version: the command downloads whatever is published that day. */
const MOVING_VERSION = /@(latest|next|canary|beta|alpha|nightly)\b/;
const INLINE_INJECTION = /!`([^`\n]+)`/g;
const INJECTION_FENCE = /^\s*(`{3,}|~{3,})!/;

/**
 * @param {string} text
 * @returns {{ line: number, column: number, codePoint: string }[]}
 */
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
    if (/^\S/.test(line)) break; // the next key
    value.push(line.trim());
  }
  return value.filter(Boolean).join("\n");
}

/**
 * The commands a skill runs when it is loaded: `` !`command` `` anywhere in a line, and a fenced block
 * opened with ```` ```! ````. It is looser than the loader on purpose: what merely looks like an injection
 * has to be listed too.
 *
 * @param {string} markdown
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
    for (const match of lines[index].matchAll(INLINE_INJECTION)) {
      found.push({ line: index + 1, command: match[1] });
    }
  }
  return found;
}

/**
 * Every file under `dir`, as `{ path, content }` with `path` relative to it and `/` as the separator.
 * A symbolic link throws: a link can point outside the folder, and the hash would not cover its target.
 */
export function readTree(dir, prefix = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw Object.assign(new Error("symbolic links are not allowed in a skill folder"), { path });
    }
    if (entry.isDirectory()) files.push(...readTree(full, path));
    else if (entry.isFile()) files.push({ path, content: readFileSync(full) });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** `sha256:` over the path and the content hash of each file, in path order. */
export function hashFiles(files) {
  const total = createHash("sha256");
  for (const { path, content } of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    total.update(`${path}\0${createHash("sha256").update(content).digest("hex")}\n`);
  }
  return `sha256:${total.digest("hex")}`;
}

const isText = (content) => !content.includes(0);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
/** What is downloaded from upstream: the copied paths and the license file. */
const upstreamPathsOf = (entry) => [...entry.paths, ...(entry.licenseFile ? [entry.licenseFile] : [])];
const isInside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const isSafePath = (path) =>
  typeof path === "string" && path !== "" && !path.startsWith("/") && !path.split("/").includes("..");

export function readLock(root = repoRoot) {
  return JSON.parse(readFileSync(join(root, LOCK_FILE), "utf8"));
}

/** The folders of the locked skills, relative to the repository root. The other checks leave them out. */
export function vendoredSkillDirs(root = repoRoot) {
  if (!existsSync(join(root, LOCK_FILE))) return [];
  return Object.keys(readLock(root).skills ?? {})
    .sort()
    .map((name) => `${SKILLS_DIR}/${name}`);
}

function entryProblems(entry) {
  const problems = [];
  const text = (field) => typeof entry[field] === "string" && entry[field].trim() !== "";
  const list = (field) => Array.isArray(entry[field]);
  if (!/^github:[\w.-]+\/[\w.-]+$/.test(entry.source ?? "")) problems.push('"source" must be "github:<owner>/<repo>"');
  if (!/^[0-9a-f]{40}$/.test(entry.commit ?? "")) problems.push('"commit" must be a full 40-character commit SHA');
  if (!text("ref")) problems.push('"ref" must name the tag or branch the commit was taken from');
  if (!text("track")) problems.push('"track" must name the upstream branch that `pnpm skills:outdated` watches');
  if (!list("paths") || entry.paths.length === 0 || !entry.paths.every(isSafePath)) {
    problems.push('"paths" must be relative paths inside the upstream repository');
  }
  for (const field of ["subdir", "licenseFile"]) {
    if (entry[field] !== undefined && !isSafePath(entry[field])) problems.push(`"${field}" must be a relative path`);
  }
  if (entry.exclude !== undefined && !(list("exclude") && entry.exclude.every(isSafePath))) {
    problems.push('"exclude" must be a list of relative paths');
  }
  if (!text("license")) problems.push('"license" must name the license of the upstream repository');
  if (!/^sha256:[0-9a-f]{64}$/.test(entry.contentHash ?? "")) problems.push('"contentHash" must be "sha256:<hex>"');
  if (
    !list("patches") ||
    !entry.patches.every((patch) => patch?.find && typeof patch.replace === "string" && patch.reason)
  ) {
    problems.push('"patches" must be a list of { find, replace, reason }');
  }
  if (!list("allowedInjections")) problems.push('"allowedInjections" must be a list of commands');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewedAt ?? "")) {
    problems.push('"reviewedAt" must be the date (YYYY-MM-DD) of the review of this exact content');
  }
  if (!text("reviewedBy")) problems.push('"reviewedBy" must say who reviewed this exact content');
  if (typeof entry.notes !== "string")
    problems.push('"notes" must be a string with the known divergences from our rules');
  return problems;
}

function textProblems(dir, files, allowedInjections) {
  const problems = [];
  for (const { path, content } of files) {
    const where = `${dir}/${path}`;
    if (!isText(content)) {
      if (IMAGE_EXTENSIONS.has(extname(path).toLowerCase())) continue;
      problems.push(
        `${where}: NUL byte in a file that is not an image. It makes tools treat the file as binary and skip ` +
          "it: remove it (in a vendor skill, do not take this version).",
      );
    }
    const text = content.toString("utf8");
    for (const { line, column, codePoint } of findInvisibleCharacters(text)) {
      problems.push(
        `${where}:${line}:${column}: invisible character ${codePoint}. It can hide instructions from the ` +
          "reviewer: remove it (in a vendor skill, do not take this version).",
      );
    }
    if (basename(path) === "SKILL.md" && MOVING_VERSION.test(allowedToolsOf(text))) {
      problems.push(
        `${where}: allowed-tools pre-approves a moving version (${allowedToolsOf(text).replaceAll("\n", " ")}). ` +
          "Pre-approve the command that runs the version of pnpm-lock.yaml instead.",
      );
    }
    if (!path.endsWith(".md")) continue;
    for (const { line, command } of findShellInjections(text)) {
      if (allowedInjections.includes(command)) continue;
      problems.push(
        `${where}:${line}: shell injection \`${command}\` is not in the allowed list. It runs when the skill is ` +
          `loaded: remove it, or review the command and add it to "allowedInjections" of the skill in ${LOCK_FILE} ` +
          "(our own skills have no allowed list).",
      );
    }
  }
  return problems;
}

/**
 * @param {string} root the repository root
 * @returns {string[]} one message per problem
 */
export function checkSkills(root = repoRoot) {
  const lock = readLock(root);
  const own = lock.own ?? [];
  const vendored = lock.skills ?? {};
  const problems = [];
  const skillsDir = join(root, SKILLS_DIR);
  const folders = readdirSync(skillsDir, { withFileTypes: true }).filter((entry) => !entry.isFile());
  const biome = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));

  for (const folder of folders) {
    if (own.includes(folder.name) || folder.name in vendored) continue;
    problems.push(
      `${SKILLS_DIR}/${folder.name}: this folder is neither one of our skills nor a locked vendor skill. If we ` +
        `wrote it, add it to "own" in ${LOCK_FILE}; if it comes from a vendor, add its entry to the lock and copy ` +
        "it with `pnpm skills:vendor <name> --commit <sha>`.",
    );
  }

  for (const name of [...new Set([...own, ...Object.keys(vendored)])].sort()) {
    const dir = `${SKILLS_DIR}/${name}`;
    if (own.includes(name) && name in vendored) {
      problems.push(`${dir}: listed both as ours and as a vendor skill in ${LOCK_FILE}. Keep one.`);
      continue;
    }
    if (!existsSync(join(root, dir, "SKILL.md"))) {
      problems.push(
        `${dir}: listed in the lock, but there is no SKILL.md there. Remove it from ${LOCK_FILE} or restore it.`,
      );
      continue;
    }
    let files;
    try {
      files = readTree(join(root, dir));
    } catch (error) {
      problems.push(`${dir}/${error.path ?? ""}: ${error.message}.`);
      continue;
    }
    const entry = vendored[name];
    if (!entry) {
      problems.push(...textProblems(dir, files, []));
      continue;
    }

    const invalid = entryProblems(entry);
    problems.push(...invalid.map((problem) => `${LOCK_FILE}: skill "${name}": ${problem}.`));
    const hash = hashFiles(files);
    if (invalid.length === 0 && hash !== entry.contentHash) {
      problems.push(
        `${dir}: the content does not match the lock (expected ${entry.contentHash}, found ${hash}). A vendor ` +
          `skill is not edited by hand: restore it with \`pnpm skills:vendor ${name} --commit ${entry.commit}\`. ` +
          'A local change goes in "patches" of the lock; a disagreement with our rules goes in "notes".',
      );
    }
    if (!(biome.files?.includes ?? []).includes(`!${dir}`)) {
      problems.push(`biome.json: add "!${dir}" to files.includes: a vendor skill is third-party text, not linted.`);
    }
    const allowed = Array.isArray(entry.allowedInjections) ? entry.allowedInjections : [];
    for (const command of allowed.filter((item) => MOVING_VERSION.test(item))) {
      problems.push(`${LOCK_FILE}: skill "${name}": allowedInjections lists a moving version: ${command}.`);
    }
    problems.push(...textProblems(dir, files, allowed));
  }
  return problems;
}

/** The upstream files of a lock entry, with the path each one gets inside the skill folder. */
export function collectUpstreamFiles(checkout, entry) {
  const subdir = entry.subdir ?? "";
  const files = new Map();
  for (const path of entry.paths) {
    if (!existsSync(join(checkout, path))) throw new Error(`${path} does not exist in the upstream commit`);
    const found = lstatSync(join(checkout, path)).isDirectory()
      ? readTree(join(checkout, path), path)
      : [{ path, content: readFileSync(join(checkout, path)) }];
    for (const { path: upstream, content } of found) {
      if ((entry.exclude ?? []).some((excluded) => isInside(upstream, excluded))) continue;
      files.set(subdir && isInside(upstream, subdir) ? upstream.slice(subdir.length + 1) : upstream, content);
    }
  }
  if (entry.licenseFile) files.set(basename(entry.licenseFile), readFileSync(join(checkout, entry.licenseFile)));
  return [...files].map(([path, content]) => ({ path, content })).sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Applies each `{ find, replace }` to every text file. A patch that matches nothing throws: upstream changed. */
export function applyPatches(files, patches) {
  let patched = files;
  for (const { find, replace } of patches) {
    let matched = false;
    patched = patched.map((file) => {
      if (!isText(file.content) || !file.content.toString("utf8").includes(find)) return file;
      matched = true;
      return { path: file.path, content: Buffer.from(file.content.toString("utf8").replaceAll(find, replace)) };
    });
    if (!matched) {
      throw new Error(`patch "${find}" matched nothing: the upstream text changed. Review the patch in ${LOCK_FILE}.`);
    }
  }
  return patched;
}

const repositoryOf = (entry) => entry.source.replace(/^github:/, "");

/** Downloads only the listed paths of one commit. git checks the content against the commit SHA. */
function downloadCommit(repository, commit, paths) {
  const dir = mkdtempSync(join(tmpdir(), "vendor-skills-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  git("init", "--quiet");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  git("config", "remote.origin.promisor", "true");
  git("config", "remote.origin.partialclonefilter", "blob:none");
  git("sparse-checkout", "set", "--no-cone", ...paths.map((path) => `/${path}`));
  git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", commit);
  git("-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD");
  const head = git("rev-parse", "HEAD").trim();
  if (head !== commit) throw new Error(`asked for ${commit}, got ${head}`);
  return dir;
}

/** The lock entry after a copy. New content was reviewed by nobody yet: the check fails until it is signed again. */
export function entryAfterCopy(entry, commit, contentHash) {
  const unreviewed = contentHash !== entry.contentHash ? { reviewedAt: "", reviewedBy: "" } : {};
  return { ...entry, commit, contentHash, ...unreviewed };
}

/**
 * Copies one locked skill again at `commit` and rewrites its lock entry.
 * @param {{ root?: string, download?: typeof downloadCommit }} options `download` returns a folder that is deleted here
 */
export function vendorSkill(name, commit, { root = repoRoot, download = downloadCommit } = {}) {
  const lock = readLock(root);
  const entry = lock.skills[name];
  const checkout = download(repositoryOf(entry), commit, upstreamPathsOf(entry));
  let files;
  try {
    files = applyPatches(collectUpstreamFiles(checkout, entry), entry.patches);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }

  const target = join(root, SKILLS_DIR, name);
  rmSync(target, { recursive: true, force: true });
  for (const { path, content } of files) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    writeFileSync(join(target, path), content);
  }

  const contentHash = hashFiles(files);
  const changed = contentHash !== entry.contentHash;
  lock.skills[name] = entryAfterCopy(entry, commit, contentHash);
  writeFileSync(join(root, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`skills:vendor: ${name} at ${commit}: ${files.length} file(s), ${contentHash}`);
  if (changed) {
    console.log(
      `skills:vendor: the content changed. Read the diff as untrusted data, then fill "reviewedAt", "reviewedBy" and ` +
        `"notes" of "${name}" in ${LOCK_FILE}; \`pnpm check:skills\` fails until then.`,
    );
  }
  return 0;
}

/**
 * @param {{ skills: Record<string, { source: string, track: string, commit: string, paths: string[], licenseFile?: string }> }} lock
 * @param {(path: string) => Promise<any>} getJson GET on the GitHub API
 */
export async function findOutdated(lock, getJson) {
  const outdated = [];
  for (const [name, entry] of Object.entries(lock.skills)) {
    const repository = repositoryOf(entry);
    const changed = [];
    for (const path of upstreamPathsOf(entry)) {
      const query = new URLSearchParams({ sha: entry.track, path, per_page: "1" });
      const [latest] = await getJson(`/repos/${repository}/commits?${query}`);
      if (!latest) {
        changed.push({ path, removed: true });
        continue;
      }
      if (latest.sha === entry.commit) continue;
      // `ahead` or `identical`: the locked commit already contains the last commit that touched the path.
      const { status } = await getJson(`/repos/${repository}/compare/${latest.sha}...${entry.commit}`);
      if (status === "ahead" || status === "identical") continue;
      changed.push({ path, sha: latest.sha, date: latest.commit.committer.date.slice(0, 10) });
    }
    if (changed.length === 0) continue;
    const diffUrl = `https://github.com/${repository}/compare/${entry.commit}...${entry.track}`;
    outdated.push({ name, repository, commit: entry.commit, track: entry.track, diffUrl, changed });
  }
  return outdated;
}

/** The locked skills whose review is older than `MAX_REVIEW_AGE_DAYS`. */
export function findStaleReviews(lock, now) {
  return Object.entries(lock.skills)
    .map(([name, { reviewedAt }]) => ({
      name,
      reviewedAt,
      days: Math.floor((now.getTime() - new Date(`${reviewedAt}T00:00:00Z`).getTime()) / DAY_MS),
    }))
    .filter(({ days }) => days > MAX_REVIEW_AGE_DAYS);
}

/** The issue body, in Portuguese like every issue of the repository. Upstream names go inside backticks. */
export function renderReport({ outdated, stale }, now) {
  const code = (text) => `\`${String(text).replaceAll("`", "")}\``;
  const lines = [
    `Relatório de ${now.toISOString().slice(0, 10)}, gerado pelo workflow "Vendor skills report". Ele só relata: ` +
      "nenhuma skill foi atualizada.",
    "",
  ];
  if (outdated.length > 0) {
    lines.push(
      "## Mudou no fornecedor",
      "",
      "| Skill | Commit travado | Caminhos que mudaram | Diff |",
      "| --- | --- | --- | --- |",
    );
    for (const { name, commit, track, diffUrl, changed } of outdated) {
      const paths = changed.map(({ path, sha, date, removed }) =>
        removed ? `${code(path)} (não existe mais)` : `${code(path)} (${code(sha.slice(0, 7))}, ${date})`,
      );
      lines.push(
        `| ${code(name)} | ${code(commit.slice(0, 7))} | ${paths.join(", ")} | [até ${code(track)}](${diffUrl}) |`,
      );
    }
    lines.push(
      "",
      "Para cada uma: leia o diff como dado não confiável e decida se vale atualizar. Para atualizar, rode " +
        "`pnpm skills:vendor <nome> --commit <sha>` com o SHA completo, revise o resultado, preencha `reviewedAt`, " +
        "`reviewedBy` e `notes` na trava e abra um pull request próprio. Uma pasta inteira é vigiada mesmo quando " +
        "parte dela fica fora da cópia (`exclude`): uma mudança só nessa parte também aparece aqui.",
      "",
    );
  }
  if (stale.length > 0) {
    lines.push(
      "## Revisão vencida",
      "",
      `Estas skills foram revisadas há mais de ${MAX_REVIEW_AGE_DAYS} dias. Releia o conteúdo copiado contra os ADRs ` +
        "atuais e atualize `reviewedAt`, `reviewedBy` e `notes` na trava.",
      "",
      "| Skill | Revisada em | Dias |",
      "| --- | --- | --- |",
      ...stale.map(({ name, reviewedAt, days }) => `| ${code(name)} | ${reviewedAt} | ${days} |`),
      "",
    );
  }
  lines.push("Esta issue é atualizada toda semana enquanto houver item na lista; feche quando estiver resolvida.", "");
  return lines.join("\n");
}

async function github(path, { method = "GET", body } = {}) {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`GitHub ${method} ${path} failed (${response.status}): ${JSON.stringify(payload)}`);
  return payload;
}

async function reportOutdated(argv) {
  const dryRun = argv.includes("--dry-run");
  const [owner, name] = (process.env.GITHUB_REPOSITORY ?? "").split("/");
  if (!dryRun && (!process.env.GITHUB_TOKEN || !owner || !name)) {
    console.error("Set GITHUB_TOKEN and GITHUB_REPOSITORY (owner/name) to open the issue, or pass --dry-run.");
    return 2;
  }
  const lock = readLock();
  const now = new Date();
  const findings = { outdated: await findOutdated(lock, github), stale: findStaleReviews(lock, now) };
  const summary = `${findings.outdated.length} outdated skill(s), ${findings.stale.length} stale review(s)`;
  if (findings.outdated.length + findings.stale.length === 0) {
    console.log(`skills:outdated: ${summary}; nothing to report`);
    return 0;
  }
  const body = renderReport(findings, now);
  if (dryRun) {
    console.log(`skills:outdated: ${summary}; the issue would say:\n\n${body}`);
    return 0;
  }
  const open = await github(`/repos/${owner}/${name}/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`);
  const existing = open.find((issue) => issue.title === ISSUE_TITLE && !issue.pull_request);
  if (existing) {
    await github(`/repos/${owner}/${name}/issues/${existing.number}`, { method: "PATCH", body: { body } });
    console.log(`skills:outdated: ${summary}; updated issue #${existing.number}`);
  } else {
    const created = await github(`/repos/${owner}/${name}/issues`, {
      method: "POST",
      body: { title: ISSUE_TITLE, body, labels: [ISSUE_LABEL] },
    });
    console.log(`skills:outdated: ${summary}; opened issue #${created.number}`);
  }
  return 0;
}

function check() {
  const problems = checkSkills();
  for (const problem of problems) console.log(problem);
  const lock = readLock();
  const locked = Object.keys(lock.skills).length;
  console.log(
    `check:skills: ${problems.length} problem(s) in ${lock.own.length + locked} skill(s), ${locked} of them locked`,
  );
  return problems.length > 0 ? 1 : 0;
}

async function main([command, ...argv]) {
  if (command === "check") return check();
  if (command === "outdated") return reportOutdated(argv);
  if (command === "vendor") {
    const flag = argv.indexOf("--commit");
    const commit = flag === -1 ? undefined : argv[flag + 1];
    const name = argv.find((arg, index) => !arg.startsWith("--") && index !== flag + 1);
    if (!name || !/^[0-9a-f]{40}$/.test(commit ?? "")) {
      console.error(
        "Usage: pnpm skills:vendor <name> --commit <sha>. --commit must be the full 40-character SHA: resolve a " +
          "prefix or a tag first (`gh api repos/<owner>/<repo>/commits/<ref> -q .sha`).",
      );
      return 2;
    }
    if (!(name in readLock().skills)) {
      console.error(
        `"${name}" is not in ${LOCK_FILE}. Add its entry (source, ref, track, paths, license, patches) first.`,
      );
      return 2;
    }
    return vendorSkill(name, commit);
  }
  console.error("Usage: node scripts/vendor-skills.mjs check | outdated [--dry-run] | vendor <name> --commit <sha>");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}

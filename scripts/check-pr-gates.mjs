// Two gates of a pull request that the description cannot show by its form alone (ADR-0087, #820): a medium or large
// issue has its plan written before the code, and a diff on permission, data or credentials has an independent review.
//
// Usage: node scripts/check-pr-gates.mjs <pr-description-file> [--base <ref>] [--before-review]
//
// `--before-review` is for the author, who runs the check before the reviewer exists. The local CI and the publishing
// script run without it, so the review has to be there by the time the pull request merges.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_BASE, git, repoRoot, visibleText } from "./pr-context.mjs";

const REVIEW_SECTION = "Revisão independente";
const VERDICT = /^VERDICT: (APPROVE|BLOCK)\s*$/gm;
const CLOSING = /^(?:closes|fixes|resolves):? +(?:[\w.-]+\/[\w.-]+)?#([1-9]\d*)/gim;
const SIZE = /\*\*Tamanho:\*\*\s*([PMG])\b/;
const PLAN_TITLE = /^(?:#{1,6}\s*|\*\*)Plano\b/m;
const PLAN_PARTS = ["arquivos", "ordem", "riscos", "prova"];

/** Permission, data and credentials, the paths of `docs/REVIEW.md` where a second reader is not optional. */
const SENSITIVE = [
  /(^|\/)migrations\//,
  /^packages\/domain\/src\/modules\/(policy|identity)\//,
  /^packages\/domain\/src\/adapters\/better-auth\//,
  /^rust\/crates\/credentials\//,
  /\.repo\.tsx?$/,
  /^(packages|apps)\/.*\/schema\.ts$/,
  /^(apps|packages|rust)\/.*(credential|secret)/i,
  /^scripts\/agent-hooks\//,
];

/** The issues the description closes, as the reader of the page sees it. */
export const closedIssues = (body) => [...visibleText(body).matchAll(CLOSING)].map((match) => Number(match[1]));

const isPlan = ({ body }) => {
  const text = body.toLowerCase();
  return PLAN_TITLE.test(body) && PLAN_PARTS.every((part) => text.includes(part));
};

/** What is wrong with this issue for the plan gate; `issue` is undefined when it could not be read. */
export function issueProblem(number, issue) {
  if (!issue) {
    return `could not read issue #${number}, so its plan is not confirmed. Check \`gh auth status\` and the number in the description.`;
  }
  const size = SIZE.exec(issue.body ?? "")?.[1];
  if (size !== "M" && size !== "G") return undefined;
  if ((issue.comments ?? []).some(isPlan)) return undefined;
  return `issue #${number} is size ${size} and has no plan. Comment it on the issue, under a "Plano" title, with the files (Arquivos), the order (Ordem), the risks (Riscos) and the proof (Prova).`;
}

export const sensitivePaths = (files) => files.filter((file) => SENSITIVE.some((pattern) => pattern.test(file)));

function reviewSection(body) {
  const lines = visibleText(body).split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${REVIEW_SECTION}`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** What is wrong with the review of this diff. Only the last verdict counts: a second round may overturn the first. */
export function reviewProblem(body, files) {
  const touched = sensitivePaths(files);
  if (touched.length === 0) return undefined;
  const verdict = [...reviewSection(body).matchAll(VERDICT)].at(-1)?.[1];
  if (verdict === "APPROVE") return undefined;
  const listed = touched.slice(0, 5).join(", ") + (touched.length > 5 ? ` and ${touched.length - 5} more` : "");
  return `this diff touches permission, data or credentials (${listed}) and needs an independent review: the section "${REVIEW_SECTION}" must end with the line \`VERDICT: APPROVE\` (docs/REVIEW.md). The author's own run, before the review, takes --before-review.`;
}

function readIssue(number) {
  const answer = spawnSync("gh", ["issue", "view", String(number), "--json", "body,comments"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 20_000,
  });
  if (answer.status !== 0) return undefined;
  try {
    return JSON.parse(answer.stdout);
  } catch {
    return undefined;
  }
}

/** Every problem of this pull request. `--before-review` waives the review and nothing else. */
export function gateProblems({ body, files, readIssue: read, beforeReview, isPromotion }) {
  const problems = closedIssues(body).flatMap((number) => issueProblem(number, read(number)) ?? []);
  // A promotion only carries what already went through this gate on its way into `development`.
  const review = beforeReview || isPromotion ? undefined : reviewProblem(body, files);
  return review ? [...problems, review] : problems;
}

function main(argv) {
  const baseAt = argv.indexOf("--base");
  const base = baseAt === -1 ? DEFAULT_BASE : argv[baseAt + 1];
  const problems = gateProblems({
    body: readFileSync(argv[0], "utf8"),
    files: git(["diff", "--name-only", "--no-renames", `${base}...HEAD`])
      .split("\n")
      .filter(Boolean),
    readIssue,
    beforeReview: argv.includes("--before-review"),
    isPromotion: git(["rev-parse", "--abbrev-ref", "HEAD"]).trim() === "development",
  });
  for (const problem of problems) console.error(`check:pr-gates: ${problem}`);
  if (problems.length === 0) console.log("check:pr-gates: the plan and the review are in place");
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

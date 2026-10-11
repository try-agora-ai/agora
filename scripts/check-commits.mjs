// Checks the subject of every commit of a pull request, and its title, against the commit format:
// `<type>: <subject>`, with a conventional type and the subject in the imperative, without a final period.
// The subject `git revert` and the Revert button of GitHub write (`Revert "<subject>"`) is accepted as it is.
// Every commit of the pull request is checked, whatever its date; only merge commits are left out.
// The language (English) is not checked here: it is a rule in AGENTS.md and docs/REVIEW.md (ADR-0015).
//
// Usage:
//   node scripts/check-commits.mjs [--base <ref>]
//   node scripts/check-commits.mjs            # in CI: reads GITHUB_EVENT_PATH
import { fileURLToPath } from "node:url";
import { git, readPrContext } from "./pr-context.mjs";

export const TYPES = ["feat", "fix", "docs", "chore", "test", "refactor", "ci", "perf", "build", "revert"];

const HEADER = new RegExp(`^(${TYPES.join("|")})(\\([a-z0-9][a-z0-9-]*\\))?!?: (.+)$`);
// The usual ways of not writing the imperative ("added", "adds", "adding").
const NOT_IMPERATIVE =
  /^(add|fix|updat|remov|chang|creat|implement|refactor|mov|renam|delet|improv|translat|us|mak)(ed|es|s|ing|d)$/i;

// What `git revert` writes, and `git revert` of a revert in recent versions of git ("Reapply").
const GENERATED_REVERT = /^(Revert|Reapply) "(.+)"$/;

/** Returns what is wrong with a commit subject or pull request title, or `undefined` when it follows the format. */
export function subjectProblem(header) {
  if (GENERATED_REVERT.test(header)) return undefined;
  const match = HEADER.exec(header);
  if (!match) {
    return (
      `must be "<type>: <subject>", with type one of ${TYPES.join(", ")} (optional scope: "fix(api): ..."), ` +
      'or the subject git revert writes: Revert "<subject>".'
    );
  }
  const subject = match[3];
  if (subject !== subject.trim()) return "has extra spaces around the subject.";
  if (/[.。]$/.test(subject)) return "must not end with a period.";
  if (/^\p{Lu}\p{Ll}/u.test(subject)) return 'must start with a lowercase verb in the imperative ("add", not "Add").';
  const firstWord = subject.split(/\s+/)[0] ?? "";
  if (NOT_IMPERATIVE.test(firstWord)) {
    return `must use the imperative: "${firstWord}" reads as past or continuous ("add", not "added" or "adds").`;
  }
  return undefined;
}

/** @param {{ sha: string, subject: string }[]} commits */
export function findBadCommits(commits) {
  return commits.flatMap(({ sha, subject }) => {
    const problem = subjectProblem(subject);
    return problem ? [`commit ${sha.slice(0, 7)} "${subject}" ${problem}`] : [];
  });
}

function main(argv) {
  const context = readPrContext(argv, process.env);
  if (context.skip) {
    console.log(`check:commits: skipped, ${context.skip}`);
    return 0;
  }
  const log = git(["log", "--no-merges", "--format=%H%x09%s", `${context.base}..${context.head}`]);
  const commits = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", subject = ""] = line.split("\t");
      return { sha, subject };
    });

  const problems = findBadCommits(commits);
  const titleProblem = context.title === undefined ? undefined : subjectProblem(context.title);
  if (titleProblem) problems.push(`pull request title "${context.title}" ${titleProblem}`);

  if (problems.length === 0) {
    console.log(`check:commits: ${commits.length} commit(s) follow the format`);
    return 0;
  }
  console.error(problems.join("\n"));
  console.error(
    '\nWrite commit subjects and pull request titles in English as "<type>: <imperative subject>", for example ' +
      '"fix: reject an empty Room name". Reword a commit with `git commit --amend` or `git rebase -i`; edit the ' +
      "title on the pull request page.",
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}

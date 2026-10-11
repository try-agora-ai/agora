// Shared by the checks that compare a pull request with its base branch and read its description
// (check-test-protection, check-new-deps, check-commits).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export function git(args, options = {}) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
}

/** Content of `path` at `ref`, or `undefined` when the file does not exist there. */
export function fileAt(ref, path) {
  try {
    return git(["show", `${ref}:${path}`], { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

/**
 * Where the pull request comes from: the description, the title, and the commits to compare.
 *
 * - In CI, everything comes from the event file (`GITHUB_EVENT_PATH`).
 * - Locally: `<body-file>` is the description saved to a file, and the base is `origin/main`
 *   unless `--base <ref>` says otherwise.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function readPrContext(argv, env) {
  const baseFlag = argv.indexOf("--base");
  const baseArg = baseFlag === -1 ? undefined : argv[baseFlag + 1];
  const bodyFile = argv.find((arg, index) => !arg.startsWith("--") && (baseFlag === -1 || index !== baseFlag + 1));

  if (!bodyFile && env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const pr = event.pull_request;
    if (!pr) return { skip: "the event is not a pull request" };
    const login = pr.user?.login ?? "";
    if (pr.user?.type === "Bot" || login.endsWith("[bot]")) return { skip: `opened by automation (${login})` };
    return { body: pr.body ?? "", title: pr.title ?? "", base: pr.base.sha, head: pr.head.sha };
  }

  return {
    body: bodyFile ? readFileSync(bodyFile, "utf8") : "",
    title: undefined,
    base: baseArg ?? "origin/main",
    head: "HEAD",
  };
}

/** The commit the branch started from: comparing against it ignores what landed on the base since. */
export function mergeBase(base, head = "HEAD") {
  try {
    return git(["merge-base", base, head], { stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error(
      `Cannot find the common ancestor of "${base}" and "${head}". Fetch the base branch with full history ` +
        "(`git fetch origin main`; in CI, `fetch-depth: 0`) or pass `--base <ref>`.",
    );
  }
}

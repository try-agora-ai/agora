// #971: the receipt of a mutation run made under the CI lock, which `ci:local` may take in place of running the step
// again on the same commit (ADR-0108). It lives in the local state, outside every worktree.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MUTATION_STEP = "test:mutation:changed";

export const receiptsDir = (env = process.env) =>
  join(env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "agora/ci/mutation-receipts");

export const receiptPath = (sha, env = process.env) => join(receiptsDir(env), `${sha}.json`);

/**
 * @param {{ sha: string, clean: boolean, base: string, exit: number, counts: Record<string, number>, startedAt: string, finishedAt: string }} receipt
 */
export function writeReceipt(receipt, env = process.env) {
  mkdirSync(receiptsDir(env), { recursive: true });
  writeFileSync(receiptPath(receipt.sha, env), `${JSON.stringify(receipt, null, 2)}\n`);
}

/** The receipt of `sha`, or undefined when there is none or it cannot be read. */
export function readReceipt(sha, env = process.env) {
  try {
    return JSON.parse(readFileSync(receiptPath(sha, env), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Whether the CI may take the receipt for the run it would make: same commit, a clean tree, the same base and a green
 * exit. Anything else, a missing field included, runs the mutation again.
 *
 * @returns {{ trusted: boolean, reason: string }}
 */
export function judgeReceipt(receipt, { sha, base }) {
  if (!receipt) return { trusted: false, reason: `no receipt for ${sha}` };
  if (receipt.sha !== sha) return { trusted: false, reason: `the receipt is for ${receipt.sha}, not ${sha}` };
  if (receipt.clean !== true) return { trusted: false, reason: "the receipt's tree had uncommitted changes" };
  if (receipt.base !== base) return { trusted: false, reason: `the receipt's base ${receipt.base} is not ${base}` };
  if (receipt.exit !== 0) return { trusted: false, reason: `the receipt's run exited ${receipt.exit}` };
  return { trusted: true, reason: `the run of ${receipt.finishedAt} on ${sha}, exit 0` };
}

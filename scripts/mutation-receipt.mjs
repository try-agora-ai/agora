// #971: the receipt of a mutation run made under the CI lock (ADR-0108). Since ADR-0114 no pull request runs or reads
// the mutation, so nothing trusts it; the run still leaves it, and the guard still refuses a hand-written one (#973).
// It lives in the local state, outside every worktree.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

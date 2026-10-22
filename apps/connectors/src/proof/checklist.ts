import { DriveApiError } from "../ports/drive-api.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import type { Check, Poll, Step } from "./run.ts";

// An id of a page, a file, a block or a token in a message: a long run of letters, digits, `-` and `_` with a digit.
const ID_LIKE = /[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*/g;
const MIN_ID_LENGTH = 16;

/**
 * An error as the report may tell it: the code of the adapter's own errors, or the message of any other with what looks
 * like an id (of a page, a file, a request) replaced, since the report goes to an issue.
 */
function describeError(error: unknown): string {
  if (error instanceof NotionApiError) return `Notion: ${error.code}`;
  if (error instanceof DriveApiError) return `Google: ${error.code}`;
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(ID_LIKE, (match) => (match.length >= MIN_ID_LENGTH ? ":id" : match));
}

/** The checks of one side, in order: each one passes, or holds the problem without a value of the accounts. */
export class Checklist {
  readonly checks: Check[] = [];

  /** Runs `look`: `true` passes, a string is the problem, an error is told by `describeError`. */
  async check(step: Step, name: string, look: () => Promise<true | string>): Promise<boolean> {
    let outcome: true | string;
    try {
      outcome = await look();
    } catch (error) {
      outcome = describeError(error);
    }
    this.checks.push(outcome === true ? { step, name, ok: true } : { step, name, ok: false, problem: outcome });
    return outcome === true;
  }
}

/**
 * Looks at `look` until it passes, up to `poll.attempts` times, `poll.waitMs` apart: for what the real services show a
 * while after they write it. The last answer is the outcome.
 */
export async function eventually(poll: Poll, look: () => Promise<true | string>): Promise<true | string> {
  let outcome: true | string = "not looked at";
  for (let attempt = 0; attempt < poll.attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, poll.waitMs));
    outcome = await look();
    if (outcome === true) return true;
  }
  return outcome;
}

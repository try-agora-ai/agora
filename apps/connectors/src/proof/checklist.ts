import { DriveApiError } from "../ports/drive-api.ts";
import { NotionApiError } from "../ports/notion-api.ts";
import type { Check, Poll, Step } from "./run.ts";
import type { Secrets } from "./secrets.ts";

// An id of a page, a file, a block or a token in a message: a long run of letters, digits, `-` and `_` with a digit.
const ID_LIKE = /[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*/g;
const MIN_ID_LENGTH = 16;

// Where a message carries a credential the command may not know (one Google renewed, one an error echoes): an
// `Authorization` header's value, a bearer token, and the OAuth parameters, in a query, a form or JSON.
const CREDENTIALS: [RegExp, string][] = [
  [/(authorization["']?\s*[:=]\s*["']?)[^\r\n"']*/gi, "$1:secret"],
  [/(bearer\s+)[^\s"',;]+/gi, "$1:secret"],
  [/((?:access_token|refresh_token|client_secret)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, "$1:secret"],
];

/**
 * The text without any of `secrets` nor a credential it carries. Each secret is taken away whole and by each of its
 * lines, since a message may tell a token with a line break split or with the break changed; by exact value, however
 * short, since a secret's length or letters say nothing of whether it may be told.
 */
function redact(text: string, secrets: readonly string[]): string {
  const values = secrets.flatMap((secret) => [secret, ...secret.split(/[\r\n]+/)]).filter((value) => value !== "");
  // The longest first, so a part does not split a whole secret that holds it.
  const known = [...new Set(values)].sort((a, b) => b.length - a.length);
  let redacted = known.reduce((each, secret) => each.replaceAll(secret, ":secret"), text);
  for (const [pattern, replacement] of CREDENTIALS) redacted = redacted.replace(pattern, replacement);
  return redacted;
}

/**
 * An error as the report may tell it: the code of the adapter's own errors, or the message of any other without its
 * secrets and with what looks like an id (of a page, a file, a request) replaced, since the report goes to an issue.
 * The secrets go first: an id taken out of the middle of a secret would leave the rest of it to be told.
 */
function describeError(error: unknown, secrets: readonly string[]): string {
  if (error instanceof NotionApiError) return `Notion: ${error.code}`;
  if (error instanceof DriveApiError) return `Google: ${error.code}`;
  const message = redact(error instanceof Error ? error.message : String(error), secrets);
  return message.replace(ID_LIKE, (match) => (match.length >= MIN_ID_LENGTH ? ":id" : match));
}

/**
 * Whether a call with a token the service refuses fails as the sync takes a refusal (#255): `unauthorized` puts the
 * connector in needs_reconnecting, and its sync waits with nothing taken out of the Core; any other code would not.
 */
export async function pausesOn(look: () => Promise<unknown>): Promise<true | string> {
  try {
    await look();
    return "the refused token was taken";
  } catch (error) {
    if (!(error instanceof NotionApiError || error instanceof DriveApiError)) throw error;
    if (error.code === "unauthorized") return true;
    return `told as ${error.code}, not unauthorized: the sync would not wait for a reconnection`;
  }
}

/** The checks of one side, in order: each one passes, or holds the problem without a value of the accounts. */
export class Checklist {
  readonly checks: Check[] = [];
  readonly #secrets: Secrets;

  /** `secrets` is read at each check, so a secret learned during the run (a renewed token) counts too. */
  constructor(secrets: Secrets) {
    this.#secrets = secrets;
  }

  /**
   * Runs `look`: `true` passes, a string is the problem, an error is told by `describeError`; the problem never holds
   * a secret of the run (`redact`).
   */
  async check(step: Step, name: string, look: () => Promise<true | string>): Promise<boolean> {
    let outcome: true | string;
    try {
      outcome = await look();
    } catch (error) {
      outcome = describeError(error, this.#secrets.values);
    }
    this.checks.push(
      outcome === true
        ? { step, name, ok: true }
        : { step, name, ok: false, problem: redact(outcome, this.#secrets.values) },
    );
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

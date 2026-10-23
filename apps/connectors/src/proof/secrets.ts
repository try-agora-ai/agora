// #260: the secrets of a run of the proof, which nothing it writes tells (`clean`, by `emit` in output.ts), and the
// only way the proof reads a token endpoint's answer. A secret enters the registry where the command obtains it: the variables as the
// configuration reads them, and every token of an answer, the Ágora's and the writers', of Notion and of Google,
// renewed or exchanged, inside `fetchToken`, before anyone else sees it. Nobody has to remember to add one.

// Where a text carries a credential the command may not know (one an error echoes): an `Authorization` header's value,
// a bearer token, and the OAuth parameters, in a query, a form or JSON.
const CREDENTIALS: [RegExp, string][] = [
  [/(authorization["']?\s*[:=]\s*["']?)[^\r\n"']*/gi, "$1:secret"],
  [/(bearer\s+)[^\s"',;]+/gi, "$1:secret"],
  [/((?:access_token|refresh_token|client_secret)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, "$1:secret"],
];

/** The secrets a run knows, in the order they were learned; read at each use, so a later one counts too. */
export class Secrets {
  readonly #values = new Set<string>();

  constructor(values: readonly string[] = []) {
    this.add(...values);
  }

  add(...values: string[]): void {
    for (const value of values) if (value !== "") this.#values.add(value);
  }

  get values(): readonly string[] {
    return [...this.#values];
  }

  /**
   * The text without any of the secrets nor a credential it carries. Each secret is taken away whole and by each of its
   * lines, since a message may tell a token with a line break split or with the break changed; by exact value, however
   * short, since a secret's length or letters say nothing of whether it may be told.
   */
  clean(text: string): string {
    const values = [...this.#values].flatMap((secret) => [secret, ...secret.split(/[\r\n]+/)]).filter((v) => v !== "");
    // The longest first, so a part does not split a whole secret that holds it.
    const known = [...new Set(values)].sort((a, b) => b.length - a.length);
    let cleaned = known.reduce((each, secret) => each.replaceAll(secret, ":secret"), text);
    for (const [pattern, replacement] of CREDENTIALS) cleaned = cleaned.replace(pattern, replacement);
    return cleaned;
  }
}

// The OAuth error codes (RFC 6749, 4.1.2.1 and 5.2): the only words of a provider's refusal the proof tells. Any other
// text of it (another `error`, `error_description`, the body) may echo what was sent or given, a token among them.
const OAUTH_CODES = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "unsupported_response_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
]);

/** `value` when it is a known OAuth error code, else nothing. */
export const oauthCode = (value: unknown): string | undefined =>
  typeof value === "string" && OAUTH_CODES.has(value) ? value : undefined;

/**
 * What the proof reads of a token endpoint's answer: the status, the tokens a success gives, a known OAuth error code
 * (`oauthCode`), and the rest of the answer, without a token, for whoever checks its shape; the rest is never told.
 */
export type TokenAnswer = {
  status: number;
  accessToken?: string;
  refreshToken?: string;
  error?: string;
  rest: Record<string, unknown>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * A token endpoint that did not answer, or answered what is not HTTP. Ours, with nothing of the HTTP client's error:
 * that one holds what the endpoint sent (in its `cause`, the headers, which may echo a secret).
 */
export class TokenEndpointError extends Error {
  constructor() {
    super("the token endpoint did not answer");
    this.name = "TokenEndpointError";
  }
}

/**
 * Calls a token endpoint and registers every token of its answer in `secrets` before reading anything else of it, a
 * refusal's as an answer the proof does not take: any string under a key that ends in `token` (`access_token`,
 * `refresh_token`, `id_token`). Throws only `TokenEndpointError`, when the endpoint does not answer.
 */
export async function fetchToken(secrets: Secrets, url: string, init: RequestInit): Promise<TokenAnswer> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new TokenEndpointError();
  }
  const body: unknown = await response.json().catch(() => undefined);
  const answer = isRecord(body) ? body : {};
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answer)) {
    if (/token$/i.test(key) && typeof value === "string") secrets.add(value);
    else rest[key] = value;
  }
  const text = (key: string) => {
    const value = answer[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const accessToken = text("access_token");
  const refreshToken = text("refresh_token");
  const error = oauthCode(answer.error);
  return {
    status: response.status,
    ...(response.ok && accessToken !== undefined ? { accessToken } : {}),
    ...(response.ok && refreshToken !== undefined ? { refreshToken } : {}),
    ...(error === undefined ? {} : { error }),
    rest,
  };
}

/** A refusal as the proof tells it: the status, and the OAuth code when it is a known one. */
export const refusal = (answer: TokenAnswer): string =>
  answer.error === undefined ? `${answer.status}, no known OAuth code` : `${answer.status} ${answer.error}`;

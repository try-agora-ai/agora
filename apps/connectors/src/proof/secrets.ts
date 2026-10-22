// #260: the secrets of a run of the proof, which no check's problem tells (`Checklist`), and the only way the proof
// reads a token endpoint's answer. A secret enters the registry where the command obtains it: the variables as the
// configuration reads them, and every token of an answer, the Ágora's and the writers', of Notion and of Google,
// renewed or exchanged, inside `fetchToken`, before anyone else sees it. Nobody has to remember to add one.

/** The secrets a run knows, in the order they were learned; read at each check, so a later one counts too. */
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
}

/**
 * What the proof reads of a token endpoint's answer: the status, the tokens a success gives, an OAuth error, and the
 * rest of the answer, without a token, for whoever checks its shape.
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
 * Calls a token endpoint and registers every token of its answer in `secrets` before reading anything else of it, a
 * refusal's as an answer the proof does not take: any string under a key that ends in `token` (`access_token`,
 * `refresh_token`, `id_token`). Throws only when the endpoint does not answer.
 */
export async function fetchToken(secrets: Secrets, url: string, init: RequestInit): Promise<TokenAnswer> {
  const response = await fetch(url, init);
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
  const error = text("error");
  return {
    status: response.status,
    ...(response.ok && accessToken !== undefined ? { accessToken } : {}),
    ...(response.ok && refreshToken !== undefined ? { refreshToken } : {}),
    ...(error === undefined ? {} : { error }),
    rest,
  };
}

import { createHash, randomBytes } from "node:crypto";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

/** #1412 (ADR-0172): where the browser lands after the provider's checkout; the server's closed list, never a path. */
export type CheckoutDestination = "billing" | "onboarding";

/** The provider's two return addresses for a checkout, from the reference of its return; the API knows its paths. */
export type CheckoutReturnUrls = (ref: string) => { successUrl: string; cancelUrl: string };

/** The provider's checkout session lasts a day; its return stays valid a little longer. */
const RETURN_SECONDS = 2 * 24 * 60 * 60;

const keyOf = (ref: string) => `checkout-return:${ref}`;

type StoredReturn = { workspaceId: string; userId: string; session: string; to: CheckoutDestination };

/** The session's id stays out of Valkey: only its hash, to compare. */
const sessionHash = (sessionId: string) => createHash("sha256").update(sessionId).digest("hex");

/**
 * #1412 (ADR-0172): a reference for the return of one checkout, kept in Valkey with the workspace, the person and the
 * session that opened it, and where it goes back. Random, so the return address names nothing and cannot be guessed.
 */
export async function issueCheckoutReturn(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  input: { sessionId: string; to: CheckoutDestination },
): Promise<string> {
  const ref = randomBytes(16).toString("base64url");
  const stored: StoredReturn = {
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    session: sessionHash(input.sessionId),
    to: input.to,
  };
  await deps.redis.putExpiring(keyOf(ref), JSON.stringify(stored), RETURN_SECONDS);
  return ref;
}

/**
 * #1412 (ADR-0172): where the browser coming back with `ref` goes: the checkout's destination, once, and only for the
 * session, person and workspace that opened it; `null` for anything else (no reference, a second return, another
 * session), which lands in Work without a checkout result. A refused return leaves the reference to its own session.
 * The return proves no payment: only the provider's webhook changes the plan.
 */
export async function resolveCheckoutReturn(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  input: { ref: string | undefined; sessionId: string },
): Promise<CheckoutDestination | null> {
  if (input.ref === undefined) return null;
  const raw = await deps.redis.get(keyOf(input.ref));
  if (raw === null) return null;
  const stored: unknown = JSON.parse(raw);
  const own =
    isStoredReturn(stored) &&
    stored.workspaceId === auth.workspaceId &&
    stored.userId === auth.userId &&
    stored.session === sessionHash(input.sessionId);
  if (!own) return null;
  // Taken only now, and once: of two returns at the same time, one gets it.
  return (await deps.redis.take(keyOf(input.ref))) === null ? null : stored.to;
}

const isStoredReturn = (value: unknown): value is StoredReturn =>
  typeof value === "object" &&
  value !== null &&
  "workspaceId" in value &&
  "userId" in value &&
  "session" in value &&
  "to" in value &&
  (value.to === "billing" || value.to === "onboarding");

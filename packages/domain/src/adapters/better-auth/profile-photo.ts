import { and, eq } from "drizzle-orm";
import {
  dangerouslyForgetPersonPhoto,
  dangerouslyStorePersonPhoto,
  type PhotoMediaType,
} from "../../modules/identity/index.ts";
import type { Clock } from "../../platform/clock.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Logger } from "../../platform/logger.ts";
import type { SignInProvider } from "../../ports/identity-provider.ts";
import { account } from "../../schema.ts";
import type { Auth } from "./better-auth-identity.ts";

// ADR-0137 (#1203): the photo of the person's Google or Microsoft profile, fetched at the end of each login and copied to
// the Ágora, so a colleague's browser never calls the provider. Neither the photo nor its address goes to a log.

/** What became of the photo at a login: kept, none at the provider (any kept before is forgotten), or not kept. */
export type ProfilePhotoResult = "stored" | "none" | "failed";

type Fetched =
  | { kind: "photo"; mediaType: PhotoMediaType; content: Uint8Array }
  | { kind: "none" }
  | {
      kind: "failed";
      reason: "no_token" | "provider_error" | "redirected" | "unsupported_type" | "too_large" | "unreachable";
    };

/** The size the `user_photo` check allows; a provider's 96 px photo is a few kilobytes. */
const MAX_BYTES = 512 * 1024;
/** The login waits for the photo; a slow provider leaves the person with their initials instead of a slow login. */
const FETCH_TIMEOUT_MS = 3000;
/** Microsoft serves set sizes; 96 px covers the largest avatar (40 px) at twice the density. */
const GRAPH_PHOTO = "https://graph.microsoft.com/v1.0/me/photos/96x96/$value";

/** The type read from the first bytes: a provider's header is not trusted, and anything else (an SVG) is refused. */
function mediaTypeOf(bytes: Uint8Array): PhotoMediaType | undefined {
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

/** Google names the photo in the ID token; only an address of Google's photo host is fetched. */
function googlePictureOf(idToken: string | undefined): URL | undefined {
  const payload = idToken?.split(".")[1];
  if (!payload) return undefined;
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  const picture = typeof claims === "object" && claims !== null && "picture" in claims ? claims.picture : undefined;
  if (typeof picture !== "string" || !URL.canParse(picture)) return undefined;
  const url = new URL(picture);
  return url.protocol === "https:" && url.hostname.endsWith(".googleusercontent.com") ? url : undefined;
}

/** The body up to `MAX_BYTES`, read as it streams: past the ceiling the rest is cancelled, never held in memory. */
async function readAtMost(response: Response): Promise<Uint8Array | undefined> {
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {
    size += chunk.value.byteLength;
    if (size > MAX_BYTES) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(chunk.value);
  }
  const content = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return content;
}

async function download(url: URL | string, init: RequestInit): Promise<Fetched> {
  // A redirect is not followed: only the hosts checked here are reached (ADR-0137).
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel();
    return { kind: "failed", reason: "redirected" };
  }
  if (response.status === 404) return { kind: "none" };
  if (!response.ok) return { kind: "failed", reason: "provider_error" };
  const content = await readAtMost(response);
  if (!content) return { kind: "failed", reason: "too_large" };
  const mediaType = mediaTypeOf(content);
  return mediaType ? { kind: "photo", mediaType, content } : { kind: "failed", reason: "unsupported_type" };
}

async function fetchPhoto(auth: Auth, db: Db, provider: SignInProvider, userId: string): Promise<Fetched> {
  const [row] = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, provider)))
    .limit(1);
  if (!row) return { kind: "failed", reason: "no_token" };
  // The library decrypts the tokens it just stored (`encryptOAuthTokens`); right after the login they are fresh.
  const tokens = await auth.api.getAccessToken({ body: { accountId: row.id, userId } });
  if (provider === "google") {
    const picture = googlePictureOf(tokens.idToken);
    return picture ? download(picture, {}) : { kind: "none" };
  }
  // The login already asks for `User.Read`, which reads the photo: no scope of its own.
  if (!tokens.accessToken) return { kind: "failed", reason: "no_token" };
  return download(GRAPH_PHOTO, { headers: { authorization: `Bearer ${tokens.accessToken}` } });
}

/**
 * Copies the person's provider photo after their login opened a session, replacing the one kept before. Never fails
 * the login: a photo not kept leaves the one before, or the initials.
 */
export async function keepProfilePhoto(
  options: {
    auth: Auth;
    db: Db;
    clock: Clock;
    count?: ((provider: SignInProvider, result: ProfilePhotoResult) => void) | undefined;
  },
  provider: SignInProvider,
  userId: string,
  log: Logger,
): Promise<void> {
  // A third party's answer: its failure, a timeout included, is a photo not kept, never an error of the login.
  const fetched = await fetchPhoto(options.auth, options.db, provider, userId).catch(
    (): Fetched => ({ kind: "failed", reason: "unreachable" }),
  );
  if (fetched.kind === "failed") {
    log.warn("profile photo not kept", { provider, reason: fetched.reason });
    options.count?.(provider, "failed");
    return;
  }
  try {
    if (fetched.kind === "photo") {
      await dangerouslyStorePersonPhoto(
        options.db,
        userId,
        { mediaType: fetched.mediaType, content: fetched.content },
        options.clock.now(),
      );
    } else {
      await dangerouslyForgetPersonPhoto(options.db, userId, options.clock.now());
    }
  } catch {
    // The session is already open: a photo that could not be stored leaves the one before, or the initials.
    log.warn("profile photo not kept", { provider, reason: "store_failed" });
    options.count?.(provider, "failed");
    return;
  }
  options.count?.(provider, fetched.kind === "photo" ? "stored" : "none");
}

import { type ConnectionListResponse, type LibraryFileListResponse, ReconnectRefusedQuery } from "@agora/contracts";
import { type ApiClient, type ApiFailure, startConnection, startReconnection } from "./api.ts";

export type Connection = ConnectionListResponse["connections"][number];

export const PROVIDER_NAMES = { notion: "Notion", google_drive: "Google Drive" } as const;

/** "Oct 3, 2026", in the reader's time zone. */
const dateText = (at: Date) => at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const timeText = (at: Date) => at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

const dayOf = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** "today at 9:42 AM", "yesterday at 6:10 PM" or "Oct 16 at 11:02 AM", as the design writes when something happened. */
export function momentText(at: Date, now: Date): string {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day =
    dayOf(at) === dayOf(now)
      ? "today"
      : dayOf(at) === dayOf(yesterday)
        ? "yesterday"
        : at.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
          });
  return `${day} at ${timeText(at)}`;
}

/** "Oct 16", or "Oct 16, 2025" in another year than `now`'s (#298). */
export const dayText = (at: Date, now: Date) =>
  at.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });

/** "just now", "5 min ago", or the moment, for what was synced last. */
export function agoText(at: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return momentText(at, now);
}

/** "1,284". */
export const countText = (count: number) => count.toLocaleString("en-US");

/** "220 KB", "1.8 MB", "64 MB": a decimal only while it says something. */
export function sizeText(bytes: number): string {
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}

/** "Connected by Ana Lima on Oct 3, 2026 · agora-admin@acme.com": who, when, and the account it reads with. */
export function connectedByText(connection: Connection): string {
  // The API has no name for a person who left the workspace.
  const who = connection.connectedBy.name ?? "a former member";
  const account = connection.account.email ?? connection.account.name;
  const by = `Connected by ${who} on ${dateText(new Date(connection.connectedAt))}`;
  return account ? `${by} · ${account}` : by;
}

/**
 * #298: "Connected by Ana Lima on Oct 3, 2026": who sent the first file of Files, and when; `null` while none was sent,
 * or when the first was sent before who sent it was kept.
 */
export function filesConnectedText(files: LibraryFileListResponse): string | null {
  if (files.connectedBy === null || files.connectedAt === null) return null;
  return `Connected by ${files.connectedBy.name ?? "a former member"} on ${dateText(new Date(files.connectedAt))}`;
}

/** Where the person went to authorize (#257): the provider, and the Connection when it was a reconnection (#255). */
export type Attempt = { provider: Connection["kind"]; connectionId: string | null };

// The provider's return names neither (#247): the tab remembers them until it is back.
const ATTEMPT_KEY = "agora:connection-attempt";

/** `false` when the browser refused to keep it: the return then says "the provider" instead of its name. */
function rememberAttempt(attempt: Attempt): boolean {
  try {
    window.sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    return true;
  } catch {
    return false;
  }
}

export function readAttempt(): Attempt | null {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(ATTEMPT_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null || !("provider" in stored)) return null;
    const { provider } = stored;
    if (provider !== "notion" && provider !== "google_drive") return null;
    const connectionId =
      "connectionId" in stored && typeof stored.connectionId === "string" ? stored.connectionId : null;
    return { provider, connectionId };
  } catch {
    return null;
  }
}

/** `false` when the browser refused: nothing was kept to forget. */
export function forgetAttempt(): boolean {
  try {
    window.sessionStorage.removeItem(ATTEMPT_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * What the address of the provider's return says (#247): the Connection created or reconnected, or the code of why
 * not, with where the person had gone. `null` for an address that is not a return.
 */
export type ProviderReturn =
  | { kind: "connected"; connectionId: string }
  | { kind: "reconnected"; connectionId: string }
  | { kind: "error"; code: string; attempt: Attempt | null; refused: Refused | null };

/** #298: the account a reconnection refused, as the provider names it: its workspace and its email. */
export type Refused = { name: string | null; email: string | null };

export function providerReturnOf(search: string, attempt: Attempt | null): ProviderReturn | null {
  const query = new URLSearchParams(search);
  const connected = query.get("connected");
  if (connected) return { kind: "connected", connectionId: connected };
  const reconnected = query.get("reconnected");
  if (reconnected) return { kind: "reconnected", connectionId: reconnected };
  const code = query.get("error");
  if (!code) return null;
  const named = ReconnectRefusedQuery.safeParse(Object.fromEntries(query));
  const refused =
    named.success && (named.data.refused_name !== undefined || named.data.refused_email !== undefined)
      ? { name: named.data.refused_name ?? null, email: named.data.refused_email ?? null }
      : null;
  return { kind: "error", code, attempt, refused };
}

/**
 * Why the return connected nothing, as the design says it (design/240-library-connections: Not authorized, Expired,
 * Reconnect refused); `connection` is the one being reconnected, when known.
 */
export function returnErrorText(
  code: string,
  attempt: Attempt | null,
  connection: Connection | null,
  refused: Refused | null = null,
): string {
  const provider = attempt ? PROVIDER_NAMES[attempt.provider] : "The provider";
  const reconnecting = attempt?.connectionId != null;
  const nothing = reconnecting ? "so the Connection wasn't changed" : "so nothing was connected";
  switch (code) {
    case "oauth_denied":
      return `${provider} didn't give Agora access, ${nothing}. ${reconnecting ? "Reconnect" : "Connect"} again and choose Allow access.`;
    case "oauth_state_invalid":
      return `The connection to ${attempt ? PROVIDER_NAMES[attempt.provider] : "the provider"} expired before it finished, ${nothing}. ${reconnecting ? "Reconnect" : "Connect"} again to start over.`;
    case "reconnect_other_workspace": {
      const workspace = connection?.account.name;
      // #298: the account refused, by its email, and its Notion workspace, when the return named them.
      const who = refused?.email ?? "The account you signed in with";
      const where = refused?.name ? `in the Notion workspace ${refused.name}` : "in another Notion workspace";
      if (refused !== null) {
        return workspace
          ? `${who} is ${where}, not ${workspace}, so the Connection wasn't changed. Reconnect with an account of ${workspace}.`
          : `${who} is ${where}, so the Connection wasn't changed. Reconnect with an account of the Connection's workspace.`;
      }
      return workspace
        ? `The account you signed in with is in another Notion workspace, not ${workspace}, so the Connection wasn't changed. Reconnect with an account of ${workspace}.`
        : "The account you signed in with is in another Notion workspace, so the Connection wasn't changed. Reconnect with an account of the Connection's workspace.";
    }
    case "connection_not_found":
      return "That Connection no longer exists, so nothing was reconnected.";
    case "forbidden":
      return `Only Owners connect sources, ${nothing}.`;
    case "provider_unavailable":
      return `${provider} or Agora didn't answer in time, ${nothing}. Try again in a few minutes.`;
    default:
      return `${provider} didn't finish the authorization, ${nothing}. ${reconnecting ? "Reconnect" : "Connect"} again to start over.`;
  }
}

/** Why the last sync failed, from its code (never a message, #251), as the design says it: Sync error. */
export function syncErrorText(code: string | null, provider: Connection["kind"]): string {
  const after = "Agora tries again on its own, and what was synced stays searchable.";
  switch (code) {
    case "source_unavailable":
    case "drive_unavailable":
      return `The last sync failed: ${PROVIDER_NAMES[provider]} didn't answer in time. ${after}`;
    case "core_unavailable":
      return `The last sync failed: Agora's index didn't answer in time. ${after}`;
    default:
      return `The last sync failed. ${after}`;
  }
}

/** "A", "A and B", "A, B and C". */
export function andList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

type RootKind = "page" | "database" | "folder" | "shared_drive";

const ROOT_KINDS: RootKind[] = ["page", "database", "folder", "shared_drive"];

const ROOT_WORDS: Record<RootKind, [string, string]> = {
  page: ["page", "pages"],
  database: ["database", "databases"],
  folder: ["folder", "folders"],
  shared_drive: ["shared drive", "shared drives"],
};

/** "2 pages and 1 database": how many roots of each kind. */
export function rootsText(roots: ReadonlyArray<{ kind: RootKind }>): string {
  return andList(
    ROOT_KINDS.flatMap((kind) => {
      const count = roots.filter((root) => root.kind === kind).length;
      if (count === 0) return [];
      return [`${countText(count)} ${ROOT_WORDS[kind][count === 1 ? 0 : 1]}`];
    }),
  );
}

/**
 * "Continue to Notion": asks the API where to authorize, connecting (`connectionId` null) or reconnecting (#255),
 * remembers where the tab went and takes the browser there. Resolves with the message of why not.
 */
export async function goAuthorize(
  client: ApiClient,
  attempt: Attempt,
  to: {
    navigate: (url: string) => void;
    onSignedOut: () => void;
    failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  },
): Promise<string | null> {
  const result =
    attempt.connectionId === null
      ? await startConnection(client, attempt.provider)
      : await startReconnection(client, attempt.connectionId);
  if (result.ok) {
    rememberAttempt(attempt);
    to.navigate(result.value.authorizationUrl);
    return null;
  }
  if (result.failure === "unauthenticated") {
    to.onSignedOut();
    return null;
  }
  if (result.failure === "refused") {
    if (result.code === "forbidden") return "Only Owners connect sources.";
    if (result.code === "not_found") return "This Connection is no longer there.";
    return `${PROVIDER_NAMES[attempt.provider]} couldn't be reached. Try again in a few minutes.`;
  }
  return to.failureText(result.failure);
}

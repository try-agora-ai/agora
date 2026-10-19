import { z } from "zod";
import { ConnectionId, UserId } from "./ids.ts";

// The sources an Owner connects by OAuth (#247): Library → Connections. One credential for the whole workspace, kept by
// the vault; the API and the web never see a token.

export const SourceProvider = z.enum(["notion", "google_drive"]);

/** Body of `POST /library/connections/start`. */
export const StartConnectionBody = z.strictObject({ provider: SourceProvider });

/** Response of `POST /library/connections/start`: where the browser goes to authorize at the provider. */
export const StartConnectionResponse = z.strictObject({ authorizationUrl: z.url({ protocol: /^https?$/ }) });
export type StartConnectionResponse = z.infer<typeof StartConnectionResponse>;

/**
 * Query of `GET /library/connections/callback`, where the provider sends the browser back: the state, and a code on
 * approval or an error on refusal. A missing state is an invalid one.
 */
export const ConnectionCallbackQuery = z.object({
  state: z.string().max(512).default(""),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().min(1).max(256).optional(),
});

/**
 * Why the return did not connect, in the `error` of the web's address it redirects to: the state is unknown, used,
 * expired or of another person; the person refused at the provider; the provider did not take the code; the provider
 * or the vault did not answer; the person no longer manages the Library.
 */
export const ConnectionErrorCode = z.enum([
  "oauth_state_invalid",
  "oauth_denied",
  "oauth_code_refused",
  "provider_unavailable",
  "forbidden",
]);
export type ConnectionErrorCode = z.infer<typeof ConnectionErrorCode>;

/**
 * A source connected by an Owner: "Connected by <person> on <date>", and the account at the provider (a Notion
 * workspace, a Google account). `authorized` until the sync comes (#251).
 */
export const ConnectionResponse = z.strictObject({
  id: ConnectionId,
  kind: SourceProvider,
  name: z.string(),
  state: z.enum(["authorized"]),
  connectedBy: z.strictObject({ id: UserId, name: z.string().nullable() }),
  connectedAt: z.iso.datetime(),
  account: z.strictObject({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() }),
});
export type ConnectionResponse = z.infer<typeof ConnectionResponse>;

/** Response of `GET /library/connections`: the oldest first. */
export const ConnectionListResponse = z.strictObject({ connections: z.array(ConnectionResponse) });
export type ConnectionListResponse = z.infer<typeof ConnectionListResponse>;

import type { ProblemCode, ToolResponse } from "@agora/contracts";
import { type ApiClient, type ApiFailure, startToolReconnection } from "./api.ts";
import { formatDate } from "./date-format.ts";

export type Tool = ToolResponse;

/** Linear comes ready (design/379-tools, P5): its name, mark and the address of its remote MCP server. */
const LINEAR = { name: "Linear", serverUrl: "https://mcp.linear.app/mcp" } as const;

/** The mark of a Tool's server: Linear's by its host, any other the MCP server's. */
export function markOf(serverUrl: string): "linear" | "mcp_server" {
  try {
    return new URL(serverUrl).hostname === new URL(LINEAR.serverUrl).hostname ? "linear" : "mcp_server";
  } catch {
    return "mcp_server";
  }
}

/** What the server calls the token: Linear's is an API key (design/379-tools, "Textos"). */
export const tokenNameOf = (serverUrl: string) => (markOf(serverUrl) === "linear" ? "API key" : "token");

export const dateText = formatDate;

/**
 * "Connected by Ana Lima on Oct 25 · agora-bot@acme.com": who, when, and the account it acts as; never the token. A
 * Tool connected by sign-in (#622) says so instead: its server does not say whose account it is.
 */
export function toolConnectedText(tool: Tool): string {
  const who = tool.connectedBy.name ?? "a former member";
  const account = tool.authMethod === "oauth" ? "signed in" : tool.account.name;
  return `Connected by ${who} on ${dateText(new Date(tool.connectedAt))} · ${account}`;
}

/** #405: "Since Oct 24 · agents can't use it", without the day for a refusal recorded before it was kept. */
export const refusedText = (tool: Tool, now: Date) =>
  tool.needsReconnectingSince === null
    ? "Agents can't use it"
    : `Since ${formatDate(new Date(tool.needsReconnectingSince), now)} · agents can't use it`;

/** "12 operations · 5 Read", and (ADR-0119) "· 2 Off" when some are turned off. */
export function operationsText(tool: Tool): string {
  const count = tool.operations.length;
  const read = tool.operations.filter((operation) => operation.access === "read").length;
  const off = tool.operations.filter((operation) => operation.access === "off").length;
  return `${count} ${count === 1 ? "operation" : "operations"} · ${read} Read${off > 0 ? ` · ${off} Off` : ""}`;
}

/** "Agents can use Linear only in the Rooms that have Product docs.", or in every Room for the workspace. */
export const audienceEffectText = (name: string, audience: { name: string } | null) =>
  audience === null
    ? `Agents can use ${name} in every Room of the workspace.`
    : `Agents can use ${name} only in the Rooms that have ${audience.name}.`;

/** The host of an address, as the errors name the server: "mcp.docs.acme.com". */
function hostOf(serverUrl: string): string {
  try {
    return new URL(serverUrl).hostname;
  } catch {
    return serverUrl;
  }
}

/** The three answers of the server the screens draw (design/379-tools), by the problem's `code` (ADR-0011). */
type ServerRefusal = "address" | "unavailable" | "token";

export function serverRefusalOf(code: ProblemCode): ServerRefusal | null {
  switch (code) {
    case "tool_server_refused":
      return "address";
    case "tool_server_unavailable":
      return "unavailable";
    case "tool_token_refused":
      return "token";
    default:
      return null;
  }
}

export const ADDRESS_REFUSED_TEXT = "Agora connects only to https addresses on the public internet.";

export const unavailableText = (serverUrl: string) =>
  `${hostOf(serverUrl)} didn't answer as an MCP server. Check the address, or try again.`;

/**
 * #622: what the address of a Tool's sign-in return says: the Tool connected or reconnected, or the code of why not.
 * `null` for an address that is not a return.
 */
/** #626 review (N1): `resumed`, the Room and the agent of a run that goes on now that the person's account is in. */
export type ToolReturn =
  | { kind: "connected" | "reconnected"; toolId: string; resumed?: { roomId: string; agentId: string } }
  | { kind: "error"; code: string };

export function toolReturnOf(search: string): ToolReturn | null {
  const query = new URLSearchParams(search);
  const connected = query.get("connected");
  const roomId = query.get("resumedRoom");
  const agentId = query.get("resumedAgent");
  if (connected)
    return { kind: "connected", toolId: connected, ...(roomId && agentId && { resumed: { roomId, agentId } }) };
  const reconnected = query.get("reconnected");
  if (reconnected) return { kind: "reconnected", toolId: reconnected };
  const code = query.get("error");
  return code ? { kind: "error", code } : null;
}

/** #622: what a Tool's page says after the sign-in brought it back. */
export const toolReturnedText = (tool: Tool, kind: "connected" | "reconnected") =>
  kind === "connected"
    ? `${tool.name} is connected with the shared account you signed in with. Agora suggested what each operation does, every active agent can use it at Read and write, and in every Room of the workspace until you choose an audience. Check both on this page.`
    : `${tool.name} is reconnected. Agents can use it again in the Rooms its audience allows.`;

/** #622: why the sign-in at a Tool's server changed nothing, by the code of its return (`ToolOAuthErrorCode`). */
export function toolReturnErrorText(code: string): string {
  switch (code) {
    case "oauth_denied":
      return "The server didn't give Agora access, so nothing changed. Try again and choose Allow.";
    case "oauth_state_invalid":
      return "The sign-in expired before it finished, so nothing changed. Start again.";
    case "forbidden":
      return "Only Owners connect tools, so nothing changed.";
    case "tool_not_found":
      return "That tool no longer exists, so nothing was reconnected.";
    case "audience_not_found":
      return "The Collection chosen as the audience was removed, so nothing changed. Start again.";
    case "tool_server_refused":
      return ADDRESS_REFUSED_TEXT;
    case "tool_server_unavailable":
      return "The server didn't answer as an MCP server, so nothing changed. Check the address, or try again.";
    case "tool_token_refused":
      return "The server refused the account you signed in with, so nothing changed. Sign in again, or connect it with an API key.";
    case "provider_unavailable":
    case "tool_oauth_unavailable":
      return "The server or Agora didn't answer in time, so nothing changed. Try again in a few minutes.";
    default:
      return "The server didn't finish the sign-in, so nothing changed. Start again.";
  }
}

/**
 * #622: "Reconnect" a Tool connected by sign-in: asks the API where to sign in again and takes the browser there; the
 * return lands on the Tool. Resolves with the message of why not.
 */
export async function goReconnectTool(
  client: ApiClient,
  tool: { id: string; name: string },
  to: {
    navigate: (url: string) => void;
    onSignedOut: () => void;
    failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  },
): Promise<string | null> {
  const result = await startToolReconnection(client, tool.id);
  if (result.ok) {
    to.navigate(result.value.authorizationUrl);
    return null;
  }
  if (result.failure === "unauthenticated") {
    to.onSignedOut();
    return null;
  }
  if (result.failure !== "refused") return to.failureText(result.failure);
  if (result.code === "not_found") return "This tool is no longer there.";
  // #623: a Tool connected with a token is not signed in again: it takes a new token on its page.
  if (result.code === "tool_auth_method_mismatch") {
    return `${tool.name} is connected with a token. Open it and choose Replace token.`;
  }
  // #623: the guard's refusal names its field ("serverUrl: …"), which is not for people; another one says why itself.
  if (result.code === "tool_server_refused") {
    return result.message.startsWith("serverUrl:") ? ADDRESS_REFUSED_TEXT : result.message;
  }
  return `${tool.name} couldn't be reached. Try again in a few minutes.`;
}

/** #624: "Shared", or "Personal · 3" with how many people connected their own account; never who. */
export const accountText = (tool: Tool) =>
  tool.accountMode === "personal" ? `Personal · ${tool.connectedAccounts}` : "Shared";

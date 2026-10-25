import type { ProblemCode, ToolResponse } from "@agora/contracts";
import { dayText } from "./connections.ts";

export type Tool = ToolResponse;

/** Linear comes ready (design/379-tools, P5): its name, mark and the address of its remote MCP server. */
export const LINEAR = { name: "Linear", serverUrl: "https://mcp.linear.app/mcp" } as const;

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

/** "Oct 25, 2026", in the reader's time zone. */
export const dateText = (at: Date) =>
  at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "Connected by Ana Lima on Oct 25, 2026 · agora-bot@acme.com": who, when, and the account it acts as; never the token. */
export function toolConnectedText(tool: Tool): string {
  const who = tool.connectedBy.name ?? "a former member";
  return `Connected by ${who} on ${dateText(new Date(tool.connectedAt))} · ${tool.account.name}`;
}

/** #405: "Since Oct 24 · agents can't use it", without the day for a refusal recorded before it was kept. */
export const refusedText = (tool: Tool, now: Date) =>
  tool.needsReconnectingSince === null
    ? "Agents can't use it"
    : `Since ${dayText(new Date(tool.needsReconnectingSince), now)} · agents can't use it`;

/** "12 operations · 5 Read". */
export function operationsText(tool: Tool): string {
  const count = tool.operations.length;
  const read = tool.operations.filter((operation) => operation.access === "read").length;
  return `${count} ${count === 1 ? "operation" : "operations"} · ${read} Read`;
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

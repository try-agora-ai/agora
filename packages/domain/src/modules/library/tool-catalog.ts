// Derived from the Dust front: front/lib/actions/mcp_internal_actions/remote_servers.ts (the remote servers' names,
// descriptions, addresses and ways of signing in), commit d875b06de1f2a7363c913e5f72f34aac367aaa34.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to package.json.

import type { CatalogClient } from "../../ports/connection-credentials.ts";

/**
 * How the vault gets an OAuth client at the server (ADR-0077): `dynamic`, by registering one (RFC 7591); `registered`,
 * the server registers none, and the operator gives the client of an app registered with it in TOOL_CATALOG_CLIENTS.
 */
type ClientRegistration = "dynamic" | "registered";

export type ToolCatalogEntry = {
  /** Stable, for the web's mark of the server: `linear`, `github`. */
  id: string;
  name: string;
  description: string;
  serverUrl: string;
  registration: ClientRegistration;
};

/**
 * #623: the remote MCP servers an Owner connects by signing in. Linear, Notion, Asana, GitLab, Intercom and Supabase as
 * Dust's catalog lists them; GitHub and Atlassian, which it does not have, from their providers' documentation, read on
 * 2026-10-31: GitHub registers no client dynamically (github/github-mcp-server#1404), and Atlassian recommends its v2
 * address (atlassian/atlassian-mcp-server). Canva is out until its redirect URI is approved (#892, with the entry to
 * restore); a Tool already on its server does not depend on this list.
 */
export const TOOL_CATALOG: readonly ToolCatalogEntry[] = [
  {
    id: "linear",
    name: "Linear",
    description: "Project management and issue tracking.",
    serverUrl: "https://mcp.linear.app/mcp",
    registration: "dynamic",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Repositories, issues, pull requests and code search.",
    serverUrl: "https://api.githubcopilot.com/mcp/",
    registration: "registered",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, create and manage pages, databases and comments.",
    serverUrl: "https://mcp.notion.com/mcp",
    registration: "dynamic",
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Jira work items, Confluence pages and Compass components.",
    serverUrl: "https://mcp.atlassian.com/v2/mcp",
    registration: "dynamic",
  },
  {
    id: "asana",
    name: "Asana",
    description: "Projects, tasks and goals.",
    serverUrl: "https://mcp.asana.com/v2/mcp",
    registration: "registered",
  },
  {
    id: "gitlab",
    name: "GitLab",
    description: "Repositories, issues, merge requests and CI/CD.",
    serverUrl: "https://gitlab.com/api/v4/mcp",
    registration: "dynamic",
  },
  {
    id: "intercom",
    name: "Intercom",
    description: "Conversations, contacts and help center articles.",
    serverUrl: "https://mcp.intercom.com/mcp",
    registration: "dynamic",
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "Databases, queries and backend projects.",
    serverUrl: "https://mcp.supabase.com/mcp",
    registration: "dynamic",
  },
];

/**
 * #622: the address as a server is matched by: the host in lower case (URL does it), no user nor password, and no slash
 * at the end, so `https://MCP.linear.app/mcp/` is still Linear's.
 */
export function serverKey(serverUrl: string): string {
  try {
    const url = new URL(serverUrl);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return serverUrl;
  }
}

/** The client the operator registered for the server, by its address; `null` when there is none. */
export function catalogClientFor(
  clients: ReadonlyArray<{ serverUrl: string; client: CatalogClient }>,
  serverUrl: string,
): CatalogClient | null {
  const key = serverKey(serverUrl);
  return clients.find((each) => serverKey(each.serverUrl) === key)?.client ?? null;
}

/** Launch pack: the catalog's id of the server at `serverUrl`, for its mark beside a request; `null` for another. */
export function catalogIdOf(serverUrl: string): string | null {
  const key = serverKey(serverUrl);
  return TOOL_CATALOG.find((entry) => serverKey(entry.serverUrl) === key)?.id ?? null;
}

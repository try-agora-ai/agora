import {
  AccessLogResponse,
  AgentBody,
  AgentListResponse,
  AgentResponse,
  AgentRoomsResponse,
  AgentSkillChoiceListResponse,
  AgentToolAccessResponse,
  AgentToolChoiceListResponse,
  AllRoomsResponse,
  CollectionAgentsResponse,
  CollectionGrantListResponse,
  CollectionGroupsResponse,
  CollectionListResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  ConnectionDocumentListResponse,
  ConnectionListResponse,
  ConnectionRootListResponse,
  ConnectionSyncResponse,
  ConnectionUsersResponse,
  CreateCollectionBody,
  CreateRoomBody,
  CreateToolBody,
  CreditWarningResponse,
  DataSourceListResponse,
  FeedbackAvailableResponse,
  LibraryFileListResponse,
  MembersResponse,
  MeResponse,
  ModelListResponse,
  NodeListResponse,
  PendingToolRequestsResponse,
  RoomListResponse,
  SkillBody,
  SkillListResponse,
  SkillResponse,
  StartToolOAuthBody,
  TalkAudienceResponse,
  ToolCatalogResponse,
  ToolListResponse,
  ToolResponse,
  ToolUsersResponse,
  WaitingOnYouResponse,
  WorkspaceRunsQuery,
  WorkspaceRunsResponse,
} from "../../packages/contracts/src/index.ts";

export const schemas = {
  AccessLogResponse,
  PendingToolRequestsResponse,
  AllRoomsResponse,
  CreateToolBody,
  WorkspaceRunsResponse,
  WorkspaceRunsQuery,
  AgentBody,
  AgentListResponse,
  AgentResponse,
  AgentRoomsResponse,
  AgentSkillChoiceListResponse,
  AgentToolAccessResponse,
  AgentToolChoiceListResponse,
  CollectionAgentsResponse,
  CollectionGrantListResponse,
  CollectionGroupsResponse,
  CollectionListResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  FeedbackAvailableResponse,
  CreditWarningResponse,
  ConnectionDocumentListResponse,
  ConnectionListResponse,
  ConnectionRootListResponse,
  ConnectionSyncResponse,
  ConnectionUsersResponse,
  CreateCollectionBody,
  CreateRoomBody,
  DataSourceListResponse,
  LibraryFileListResponse,
  MeResponse,
  MembersResponse,
  ModelListResponse,
  NodeListResponse,
  RoomListResponse,
  SkillBody,
  SkillListResponse,
  SkillResponse,
  StartToolOAuthBody,
  TalkAudienceResponse,
  ToolCatalogResponse,
  ToolListResponse,
  ToolResponse,
  ToolUsersResponse,
  WaitingOnYouResponse,
};

// #844: fictional long names, served only at the network boundary and checked against public contracts.
const id = (kind: string, suffix: string) => `${kind}_0199e5c2-7f3a-7b4c-8d5e-6f708192${suffix}`;
export const ids = {
  user: id("user", "a5d1"),
  member: id("user", "a4b1"),
  workspace: id("workspace", "a3b5"),
  collection: id("collection", "a4c1"),
  source: id("datasource", "a4a1"),
  filesSource: id("datasource", "a4a3"),
  connection: id("connection", "a5c1"),
  tool: id("tool", "a8c1"),
  skill: id("skill", "a3d1"),
  agent: id("agent", "a3e1"),
  room: id("room", "a3c1"),
};
const date = "2026-10-25T13:14:00.000Z";
export const names = {
  collection: "Customer research and product discovery — international teams",
  agent: "International Research Atlas",
  skill: "CustomerResearchEvidenceAndInternationalInterviewSynthesis",
  tool: "International customer research and project tracking",
  node: "InternationalCustomerResearchEvidenceAndQuarterlyPlanningReference",
  room: "International customer discovery and quarterly product planning",
};
const instructions =
  "Quote the evidence, then explain the finding.\n\nUse a table for customer segments and next actions.\n\n```text\nInternationalCustomerResearchEvidenceAndQuarterlyPlanningReference\n```";
const author = { id: ids.user, name: "Ana Lima" };
const collection = {
  id: ids.collection,
  name: names.collection,
  items: [
    { dataSourceId: ids.source, nodeId: "roadmap", title: names.node, nodeKind: "notion_page" },
    { dataSourceId: ids.filesSource, nodeId: null, title: "Files", nodeKind: null },
  ],
  createdAt: date,
  canManage: true,
};
const tool = {
  id: ids.tool,
  name: names.tool,
  serverUrl: "https://research.invalid/mcp/international-customer-research",
  audience: { collectionId: ids.collection, name: names.collection },
  account: { name: "international-customer-research-operations@example.invalid" },
  connectedBy: author,
  connectedAt: date,
  needsReconnecting: false,
  needsReconnectingSince: null,
  authMethod: "oauth",
  accountMode: "shared",
  connectedAccounts: 0,
  operations: [
    {
      name: "list_international_customer_research_evidence_and_interview_findings",
      description: "Read customer interview findings grouped by country and segment.",
      inputSchema: { type: "object", properties: { international_customer_research_reference: { type: "string" } } },
      access: "read",
      readOnlyHint: true,
      problem: null,
    },
  ],
};
const skill = {
  id: ids.skill,
  name: names.skill,
  description: "Turns interviews from international customer teams into evidence and practical next actions.",
  whenToUse: "Use when a person asks about international customer interviews, patterns and evidence.",
  instructions,
  version: 2,
  archived: false,
  editedAt: date,
  tools: [{ id: ids.tool, name: names.tool }],
  usedBy: [{ id: ids.agent, name: names.agent, archived: false }],
  origin: "workspace",
};
const agent = {
  id: ids.agent,
  name: names.agent,
  description: "Summarizes international customer evidence and proposes next actions for the product team.",
  instructions,
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 3,
  archived: false,
  createdBy: author,
  editedBy: author,
  canManage: true,
  tools: [{ id: ids.tool, name: names.tool }],
  skills: [{ id: ids.skill, name: names.skill, archived: false }],
  collections: [{ id: ids.collection, name: names.collection }],
  hiddenCollectionCount: 0,
};
const root = { id: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1", kind: "page", title: names.node, selected: true };
const connection = {
  id: ids.connection,
  kind: "notion",
  name: "Notion",
  state: "authorized",
  connectedBy: author,
  connectedAt: date,
  account: {
    id: "fixture-acme-notion",
    name: "Acme international product research workspace",
    email: "international-customer-research-operations@example.invalid",
  },
};
const sync = {
  connectionState: "authorized",
  reconnectReason: null,
  status: "synced",
  selection: [root.id],
  documents: 17,
  truncated: 1,
  failed: 0,
  skipped: { unsupportedType: 0, tooLarge: 0 },
  startedAt: date,
  finishedAt: date,
  errorCode: null,
  needsReconnectingSince: null,
  delayedCode: null,
  delayedSince: null,
};
const files = ["indexed", "queued", "truncated", "failed"].map((status, index) => ({
  id: id("file", `a7${10 + index}`),
  name: `InternationalCustomerResearchEvidenceAndQuarterlyPlanningReference-${index + 1}.pdf`,
  kind: "pdf",
  sizeBytes: 1887437,
  status,
  textBytes: status === "queued" || status === "failed" ? null : 40000,
  failureCode: status === "failed" ? "no_extractable_text" : null,
  createdAt: date,
  uploadedBy: author,
}));

export type Reply = {
  schema: keyof typeof schemas;
  status: number;
  body: unknown;
  requestSchema?: keyof typeof schemas;
  expectedRequest?: unknown;
};
export type LibraryCase =
  | "collections"
  | "collection"
  | "collectionAccess"
  | "editor"
  | "connections"
  | "connection"
  | "tools"
  | "tool"
  | "skills"
  | "files"
  | "agent"
  | "skill"
  | "skillEditor"
  | "allRooms"
  | "runs"
  | "addTool";
export const paths: Record<LibraryCase, string> = {
  allRooms: "/manage/rooms",
  runs: "/manage/runs",
  addTool: "/library/tools",
  collections: "/library/collections",
  collection: `/library/collections/${ids.collection}`,
  collectionAccess: `/library/collections/${ids.collection}`,
  editor: `/library/collections/${ids.collection}/edit`,
  connections: "/library/connections",
  connection: `/library/connections/${ids.connection}`,
  tools: "/library/tools",
  tool: `/library/tools/${ids.tool}`,
  skills: "/library/skills",
  files: "/library/connections/files",
  agent: `/library/agents/${ids.agent}/edit`,
  skill: `/library/skills/${ids.skill}`,
  skillEditor: `/library/skills/${ids.skill}/edit`,
};

export const addedToolInput = {
  name: "Fixture MCP",
  serverUrl: "https://mcp.fixture.invalid",
  token: ["fixture", "tool", "token"].join("-"),
  accountName: "Fixture account",
  audience: null,
};

const addedToolId = id("tool", "a8c2");

export function routesFor(surface: LibraryCase): Record<string, Reply> {
  const routes: Record<string, Reply> = {};
  const get = (path: string, schema: keyof typeof schemas, body: unknown, status = 200) => {
    routes[`GET /api${path}`] = { schema, status, body };
  };
  get("/me", "MeResponse", {
    user: { ...author, email: "ana@example.invalid" },
    workspace: { id: ids.workspace, name: "Acme", slug: "acme-fixture", role: "owner" },
  });
  get("/rooms", "RoomListResponse", { rooms: [] });
  // The sidebar's "Waiting on you" badge (ADR-0126) reads it on every page.
  get("/waiting", "WaitingOnYouResponse", {
    approvals: [],
    agentsWaiting: [],
    failures: [],
    mentions: [],
    updates: [],
    needsYou: 0,
    updatesSinceYouLeft: 0,
  });
  // #1232: the shell asks whether the Agora team takes feedback here, to offer "Send feedback" in the profile menu.
  get("/feedback", "FeedbackAvailableResponse", { available: true });
  // #1351 (ADR-0160): an Owner's shell reads the share of the cycle's credits at each page; none reached here.
  get("/billing/warning", "CreditWarningResponse", { threshold: null });
  get("/rooms?archived=true", "RoomListResponse", { rooms: [] });
  get("/collections", "CollectionListResponse", {
    collections: [{ ...collection, peopleWithAccess: 1, roomCount: 1 }],
    canCreate: true,
  });
  get(`/collections/${ids.collection}`, "CollectionResponse", collection);
  get(`/collections/${ids.collection}/rooms`, "CollectionRoomsResponse", {
    rooms: [{ id: ids.room, name: names.room }],
    otherRooms: 0,
  });
  // #758 (ADR-0082): "Used by" also lists the agents that know the Collection, in a reading of its own.
  get(`/collections/${ids.collection}/agents`, "CollectionAgentsResponse", {
    agents: [{ id: ids.agent, name: names.agent }],
    otherAgents: 0,
  });
  get(`/collections/${ids.collection}/groups`, "CollectionGroupsResponse", { grants: [], groups: [] });
  get(`/collections/${ids.collection}/grants`, "CollectionGrantListResponse", {
    grants: [
      { person: { id: ids.member, name: "Bruno Costa International Research" }, grantedBy: author, grantedAt: date },
    ],
  });
  get("/members", "MembersResponse", {
    members: [
      {
        userId: author.id,
        name: author.name,
        email: "ana@example.invalid",
        role: "owner",
        canCreateAgents: true,
        allowedToCreateAgents: false,
      },
      {
        userId: ids.member,
        name: "Bruno Costa International Research",
        email: "bruno@example.invalid",
        role: "member",
        canCreateAgents: false,
        allowedToCreateAgents: false,
      },
    ],
    invites: [],
  });
  get("/library/data-sources", "DataSourceListResponse", {
    dataSources: [
      { id: ids.source, name: "Notion", kind: "notion" },
      { id: ids.filesSource, name: "Files", kind: "upload" },
    ],
  });
  get(`/library/data-sources/${ids.source}/nodes`, "NodeListResponse", {
    nodes: [{ id: "roadmap", title: names.node, kind: "notion_page", hasChildren: false }],
    nextCursor: null,
  });
  get(`/library/data-sources/${ids.filesSource}/nodes`, "NodeListResponse", { nodes: [], nextCursor: null });
  get("/library/connections", "ConnectionListResponse", { connections: [connection] });
  get(
    `/library/connections/${ids.connection}/sync`,
    "ConnectionSyncResponse",
    surface === "connection"
      ? {
          ...sync,
          connectionState: "needs_reconnecting",
          reconnectReason: "provider_unauthorized",
          needsReconnectingSince: date,
        }
      : sync,
  );
  get(`/library/connections/${ids.connection}/roots`, "ConnectionRootListResponse", {
    roots: [root],
    readAt: date,
    reading: false,
  });
  get(`/library/connections/${ids.connection}/collections`, "ConnectionUsersResponse", {
    collections: [{ id: ids.collection, name: names.collection }],
  });
  for (const list of ["cut", "skipped"])
    get(`/library/connections/${ids.connection}/documents?limit=3&list=${list}`, "ConnectionDocumentListResponse", {
      documents:
        list === "cut"
          ? [{ id: root.id, kind: "page", title: names.node, parentTitle: names.collection, reason: "cut" }]
          : [],
      nextCursor: null,
    });
  get("/library/files", "LibraryFileListResponse", { files: files, connectedBy: author, connectedAt: date });
  get("/library/tools", "ToolListResponse", { tools: [tool] });
  get(`/library/tools/${ids.tool}`, "ToolResponse", tool);
  get(`/library/tools/${ids.tool}/agents`, "ToolUsersResponse", {
    agents: [{ id: ids.agent, name: names.agent, archived: false }],
  });
  // #1406 (ADR-0168): an Owner reads each agent's level on the Tool, on its page and on the one Add tool opens, and
  // the agent's level on each Tool, in its editor.
  const access = { agent: { id: ids.agent, name: names.agent }, tool: { id: ids.tool, name: names.tool } };
  get(`/library/tools/${ids.tool}/access`, "AgentToolAccessResponse", { items: [{ ...access, level: "ask" }] });
  get(`/library/tools/${addedToolId}/access`, "AgentToolAccessResponse", { items: [] });
  get(`/library/tools/access?agentId=${ids.agent}`, "AgentToolAccessResponse", {
    items: [{ ...access, level: "ask" }],
  });
  get("/library/tools/catalog", "ToolCatalogResponse", {
    items: [
      {
        id: "fixture-research",
        name: names.tool,
        description: "Read customer research and interview findings.",
        serverUrl: tool.serverUrl,
        available: true,
        tool: null,
      },
    ],
  });
  get("/library/skills", "SkillListResponse", { skills: [skill] });
  get(`/library/skills/${ids.skill}`, "SkillResponse", skill);
  get("/agents", "AgentListResponse", { agents: [agent], canCreate: true });
  get(`/agents/${ids.agent}`, "AgentResponse", agent);
  get(`/agents/${ids.agent}/rooms`, "AgentRoomsResponse", {
    rooms: [{ id: ids.room, name: names.room }],
    otherRooms: 0,
  });
  // ADR-0169: the editor of a saved agent shows who can talk to it; the whole workspace here.
  get(`/agents/${ids.agent}/talk-audience`, "TalkAudienceResponse", {
    kind: "workspace",
    people: [],
    groups: [],
    canChange: true,
    choices: { people: [], groups: [] },
  });
  get("/agents/models", "ModelListResponse", { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] });
  get("/agents/tools", "AgentToolChoiceListResponse", {
    tools: [{ id: ids.tool, name: names.tool, serverUrl: tool.serverUrl, audience: { name: names.collection } }],
  });
  get("/agents/skills", "AgentSkillChoiceListResponse", {
    skills: [{ id: ids.skill, name: names.skill, description: skill.description }],
  });
  get("/rooms/all", "AllRoomsResponse", { rooms: [] });
  get("/rooms/access-log", "AccessLogResponse", { entries: [], owners: [] });
  get("/runs", "WorkspaceRunsResponse", { runs: [], next: null, total: { count: 0, costMicroUsd: 0 } });
  // #1405: Manage → Runs lists the agents' pending Tool requests for an Owner; none waits here.
  get("/tool-requests", "PendingToolRequestsResponse", { requests: [] });
  if (surface === "addTool")
    routes["POST /api/library/tools"] = {
      schema: "ToolResponse",
      requestSchema: "CreateToolBody",
      expectedRequest: addedToolInput,
      status: 201,
      body: {
        ...tool,
        id: addedToolId,
        name: addedToolInput.name,
        serverUrl: addedToolInput.serverUrl,
        audience: null,
        authMethod: "api_key",
        account: { name: addedToolInput.accountName },
      },
    };
  return routes;
}

// Response names are not all bounded; validate editable long values against the input contracts too.
export const inputChecks: Array<{ schema: keyof typeof schemas; body: unknown }> = [
  {
    schema: "CreateCollectionBody",
    body: { name: names.collection, items: [{ dataSourceId: ids.source, nodeId: "roadmap" }] },
  },
  { schema: "CreateRoomBody", body: { name: names.room } },
  {
    schema: "AgentBody",
    body: {
      name: names.agent,
      description: agent.description,
      instructions: `${instructions}\n\nAlways cite the interview date.`,
      model: "gpt-5",
      toolIds: [ids.tool],
      skillIds: [ids.skill],
      collectionIds: [ids.collection],
    },
  },
  {
    schema: "SkillBody",
    body: {
      name: names.skill,
      description: skill.description,
      whenToUse: skill.whenToUse,
      instructions: `${instructions}\n\nList one next action for each finding.`,
      toolIds: [ids.tool],
    },
  },
  {
    schema: "StartToolOAuthBody",
    body: {
      name: names.tool,
      serverUrl: tool.serverUrl,
      audience: { collectionId: ids.collection },
      accountMode: "shared",
    },
  },
];

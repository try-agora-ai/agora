import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool } from "../../ports/agent-runtime.ts";
import type { ToolServer } from "../../ports/tool-server.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";
import { findWorkspaceFeatures } from "../identity/index.ts";
import { hasRoomCollections, type RoomTool, readRoomSearchScope, runToolIds } from "../library/index.ts";
import { recallMemory } from "../memory/index.ts";
import { type AgoraHelpPages, METIS_PLATFORM_SKILLS } from "../metis/index.ts";
import { canRunAnswerFor, canUseFeature } from "../policy/index.ts";
import { requireRoomAccess } from "../rooms/index.ts";
import type { RetrievedSource } from "./citations.ts";
import {
  DEFER_ABOVE_OPERATIONS,
  DEFER_ABOVE_TOKENS,
  type DeferredOperation,
  deferredInstructions,
  findOperationsTool,
} from "./find-operations-tool.ts";
import { operationAlias, operationTools, toolInstructions } from "./operation-tools.ts";
import { proposeSkillTools } from "./propose-skill-tool.ts";
import { MEMORY_INSTRUCTIONS, recallMemoryTool } from "./recall-memory-tool.ts";
import { requestToolTool } from "./request-tool-tool.ts";
import { roomFileTool } from "./room-file-tool.ts";
import { roomHistoryTools } from "./room-history-tools.ts";
import { tokensOf } from "./run-prompt.ts";
import { CITATION_INSTRUCTIONS, searchTool } from "./search-tool.ts";
import { WAIT_INSTRUCTIONS, waitForRunTool } from "./wait-for-run.ts";

// #250: the Tool Gateway: it builds the tools of a run. `search_library` (D15 of epic #2) reaches the index only through
// the Room's Collections (Retrieval Tools, in the model; `search-tool.ts`). #384: and each operation of the Tools the
// agent version was given that apply in the Room (ADR-0064), whose reads run here, in the agent's loop, and whose writes
// do not (`operation-tools.ts`).

/**
 * #319: how many chunks a search gives the model, by the model's id (`agent_version.model`), and for a model with no
 * number of its own. The run worker's configuration holds them; the starting values are justified in ADR-0048.
 */
export type SearchTopK = { fallback: number; byModel: Record<string, number> };

export const topKFor = (searchTopK: SearchTopK, model: string): number =>
  Object.hasOwn(searchTopK.byModel, model) ? (searchTopK.byModel[model] ?? searchTopK.fallback) : searchTopK.fallback;

/** The tools of a run, and what its instructions gain with them; none in a Room without a Collection or a Tool. */
export type RunTools = { tools: AgentTool[]; instructions: string | null };

/** #384: what the operations of the Tools need besides the Room: the servers, and the vault for their tokens. */
export type ToolGatewayDeps = { toolServer: ToolServer; toolTokens: ToolTokens; agoraHelp?: AgoraHelpPages };

/** #385: how often a wait for another run reads the Postgres, and for how long at most (P2: 10 minutes). */
export type RunWait = { pollMs: number; maxMs: number };

export type RunToolsInput = {
  runId: string;
  roomId: string;
  agentId: string;
  /** #384: the run's agent version, whose Tools it may use where they apply. */
  agentVersionId: string;
  topK: number;
  received: RetrievedSource[];
  step: () => boolean;
  permissionsVersion: number | null;
  onPermissionsChanged: (current: number) => void;
  /**
   * #386: told the write the model asked for, once it may be asked: the run pauses on it for the Room's approval.
   * Without it, as in a run of a workflow from before #386, a write only answers that it needs an approval.
   */
  onApprovalNeeded?: ((action: PendingAction) => void) | undefined;
  /** #385: the wait for another run (`wait_for_run`). */
  runWait: RunWait;
  /** #385: a sign of life of the run while a tool waits, as the model's stream gives one while it writes. */
  onProgress: () => void;
  /**
   * #986: whether the run's context left older messages of the Room out (#984). Only then does the run reach them, with
   * `search_room_history` and `read_room_messages`.
   */
  historyCut?: boolean | undefined;
  /**
   * #1404 (ADR-0167): the deferred operations the reply loaded before it paused, which count in the run's limit of
   * loaded operations when it goes on.
   */
  loadedBefore?: string[] | undefined;
  /** #1404 (ADR-0123): a Routine sent the request the run answers, so the search names no Tool the agent lacks. */
  byRoutine?: boolean | undefined;
};

/** #386: a write of a Tool the run waits for a person of the Room to approve, as the model asked for it. */
export type PendingAction = {
  toolId: string;
  toolName: string;
  operation: string;
  args: Record<string, unknown>;
  /** #626 (ADR-0078): the run waits for the requester's own account on a personal Tool, not for a decision. */
  needsAccount?: true;
};

/**
 * The tools of the run of `run.roomId`, decided as its model's turn starts: `search_library` only when the Room has a
 * Collection (`searchTool`), and the operations of the Tools of the agent version that apply in the Room, read in the
 * same snapshot as the version of its permissions (`operationTools`). #986: and the Room's own history, only when the
 * run's context left part of it out (`roomHistoryTools`).
 */
export async function runTools(
  deps: Pick<Deps, "db" | "logger" | "libraryIndex" | "redis" | "clock" | "messageAttachments"> & ToolGatewayDeps,
  auth: AuthContext,
  input: RunToolsInput,
): Promise<RunTools> {
  const access = await requireRoomAccess(deps, auth, input.roomId, canRunAnswerFor);
  if (!access.ok) return { tools: [], instructions: null };
  // #799: Collections and account Tools in personal conversations arrive in P3 and P6.
  if (access.value.kind === "personal") {
    // ADR-0169: a catalog agent in a personal conversation has no Tools there yet (#799), nor Metis's.
    if (access.value.conversationAgentId !== undefined) return { tools: [], instructions: null };
    const offered = METIS_PLATFORM_SKILLS.flatMap(({ tools }) => tools(deps.agoraHelp ?? new Map()));
    return {
      // #932: the proposal must carry the permissions snapshot captured by this generation.
      tools: [
        await recallMemoryTool(deps, auth, input),
        ...offered.map((tool) => ({
          ...tool,
          execute: async (args: Record<string, string>, signal: AbortSignal) => {
            if (!input.step()) return { content: "The run reached its step limit.", resultCount: 0 };
            return tool.execute(args, signal);
          },
        })),
        ...(input.permissionsVersion === null
          ? []
          : await proposeSkillTools(deps, auth, { ...input, permissionsVersion: input.permissionsVersion })),
      ],
      instructions: MEMORY_INSTRUCTIONS,
    };
  }
  // #644: with the Tools of the version's Skills (ADR-0080); the Room still decides which apply.
  const agentToolIds = await runToolIds(deps.db, auth, input.agentVersionId);
  const scope = await readRoomSearchScope(deps, auth, { ...input, agentToolIds });
  // The run points at its Room by a foreign key, and Rooms are never deleted (ADR-0024).
  if (scope === undefined) throw new Error("The Room of a run was not found");
  const operations = operationTools(deps, auth, input, agentToolIds, scope.tools);
  // #755: only a Room where the run's agent reaches a Collection offers its search.
  const search = (await hasRoomCollections(deps.db, auth, input.roomId, input.agentId))
    ? searchTool(deps, auth, input, agentToolIds)
    : [];
  const wait = await waitForRunTool(deps, auth, input);
  const history = input.historyCut === true ? await roomHistoryTools(deps, auth, input) : [];
  // Founder's request (2026-11-13): an older message's files, read on demand, even when the whole Room fits.
  const files = await roomFileTool(deps, auth, input);
  const recalled = await recallMemory(deps, auth, { roomId: input.roomId, includeHistory: true });
  const memory = recalled.ok && recalled.value.length > 0 ? [await recallMemoryTool(deps, auth, input)] : [];
  const withOperations = scope.tools.filter((tool) => tool.operations.length > 0);
  const fixed = [...history, ...files, ...memory, ...search];
  const deferring = await defersOperations(deps, auth, operations);
  const finder = deferring
    ? // The search and, once it names a Tool the agent lacks, the request for it (#1405).
      findOperationsTool(deps, auth, input, agentToolIds, deferredOf(scope.tools), fixed.length + wait.length + 2)
    : undefined;
  const instructions = [
    ...(memory.length > 0 ? [MEMORY_INSTRUCTIONS] : []),
    ...(search.length > 0 ? [CITATION_INSTRUCTIONS] : []),
    ...(operations.length > 0 ? [toolInstructions(withOperations)] : []),
    ...(finder !== undefined
      ? [
          deferredInstructions(
            withOperations.map((tool) => ({
              prefix: tool.prefix,
              operations: tool.operations.map((operation) => operationAlias(operation.name)),
            })),
          ),
        ]
      : []),
    ...(wait.length > 0 ? [WAIT_INSTRUCTIONS] : []),
  ];
  return {
    tools:
      finder === undefined
        ? [...fixed, ...operations, ...wait]
        : [
            ...fixed,
            finder.tool,
            ...wait,
            requestToolTool(deps, auth, input, agentToolIds),
            // #1404 (ADR-0167): each operation as before, declared only once the search, or a call by its name, loads it.
            ...operations.map((tool) => ({
              ...tool,
              deferred: true as const,
              whenUndeclared: finder.loadByName(tool.name),
            })),
          ],
    instructions: instructions.length === 0 ? null : instructions.join("\n\n"),
  };
}

/**
 * #1404 (ADR-0167, D3, D6): whether the run's operations are deferred: only in a workspace with the `operation_search`
 * feature, and only above DEFER_ABOVE_OPERATIONS operations or DEFER_ABOVE_TOKENS tokens of their definitions. Below,
 * every operation goes as before, and the search is not offered.
 */
async function defersOperations(deps: Pick<Deps, "db">, auth: AuthContext, operations: AgentTool[]): Promise<boolean> {
  if (operations.length === 0) return false;
  const definitions = tokensOf(
    JSON.stringify(
      operations.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: "inputSchema" in tool ? tool.inputSchema : tool.parameters,
      })),
    ),
  );
  if (operations.length <= DEFER_ABOVE_OPERATIONS && definitions <= DEFER_ABOVE_TOKENS) return false;
  const features = await findWorkspaceFeatures(deps, auth);
  return features !== undefined && canUseFeature(features, "operation_search");
}

/** The operations of `tools` as the search knows them, named as `operationTools` names their actions. */
const deferredOf = (tools: Array<Pick<RoomTool, "id" | "prefix" | "operations">>): DeferredOperation[] =>
  tools.flatMap((tool) =>
    tool.operations.map((operation) => ({
      name: `${tool.prefix}__${operationAlias(operation.name)}`,
      toolId: tool.id,
      operation: operation.name,
    })),
  );

/**
 * #1404 (ADR-0167): the tokens of the definitions the run's first call sends: every tool but the deferred ones, and
 * of those the ones a paused reply had loaded (`restored`), which the runtime declares from its first call on.
 */
export function declaredDefinitionTokens(tools: AgentTool[], restored: readonly string[]): number {
  return tokensOf(
    JSON.stringify(
      tools
        .filter((tool) => !tool.deferred || restored.includes(tool.name))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: "inputSchema" in tool ? tool.inputSchema : tool.parameters,
        })),
    ),
  );
}

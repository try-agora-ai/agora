import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput, OperationSearchOutcome } from "../../ports/agent-runtime.ts";
import { type OperationSearchScope, type RoomTool, readOperationSearchScope } from "../library/index.ts";
import type { UnavailableOperationReason } from "../policy/index.ts";
import { parseOperationQuery, rankOperations, termsOf } from "./operation-search.ts";
import { operationAlias } from "./operation-tools.ts";
import { REQUEST_TOOL } from "./request-tool-tool.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

// #1404 (ADR-0167): the search of operations. Above a threshold, the operations of the Tools that apply in the Room
// are deferred: the run's instructions list their names, and `find_operations` loads the ones the model needs, by
// words or by exact names, through the runtime's load (#1403). What it loads is the same tool as before, whose every
// call reads the Room again (`operation-tools.ts`): the search only decides when a definition reaches the model.

const FIND_OPERATIONS = "find_operations";
/** ADR-0167 (7.7): results per search, by default and at most; operations loaded per Run; tools declared per request. */
const RESULTS_DEFAULT = 5;
const RESULTS_MAX = 10;
const LOADED_MAX = 40;
const DECLARED_MAX = 128;
/** How much of an operation's description a result line shows, and how many of the other kinds of lines at most. */
const LINE_MAX = 200;
const NOTICES_MAX = 3;
/** ADR-0167 (D3): above this many operations, or this many tokens of their definitions, they are deferred. */
export const DEFER_ABOVE_OPERATIONS = 20;
export const DEFER_ABOVE_TOKENS = 10_000;
/** ADR-0167 (D4): above this many deferred names, the instructions list only each Tool and its count. */
const NAMES_LISTED_MAX = 400;

const PERMISSIONS_CHANGED = "The Room's permissions changed while you worked: nothing was loaded.";
const STEP_LIMIT = "The run reached its limit: nothing was loaded.";
const LOADED_NOTE = "Loaded: available from your next call.";

/** A deferred operation as the search knows it: its action's name, its Tool and its operation. */
export type DeferredOperation = { name: string; toolId: string; operation: string };

const REASONS: Record<UnavailableOperationReason, string> = {
  needs_reconnecting: "its Tool's account needs reconnecting, which an Owner of the workspace does",
  turned_off: "an Owner of the workspace turned it off",
};

const firstLine = (text: string | null) => {
  const line = (text ?? "").split("\n", 1)[0]?.trim() ?? "";
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
};

/** What a found operation needs before it does anything, as the model reads it in the result. */
function needs(tool: RoomTool, access: "read" | "write"): string {
  if (tool.accountMissing) return "Needs the requester's own account";
  return access === "read" ? "Read" : "Needs approval";
}

/**
 * #1404 (ADR-0167): the run's search of its deferred operations, and what a call of one by its name answers before it
 * is loaded. `fixedCount` is how many tools the run declares from its first call, so the loaded ones never take a
 * request past DECLARED_MAX. The operations loaded before a pause (`input.loadedBefore`) count in the Run's limit.
 */
export function findOperationsTool(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: RunToolsInput,
  agentToolIds: string[],
  deferred: DeferredOperation[],
  fixedCount: number,
): { tool: AgentTool; loadByName: (name: string) => () => Promise<AgentToolOutput> } {
  // Every name loaded before a pause counts in the limit, even one whose operation left the Tool since: it was loaded
  // in this Run, and forgetting it would let the Run load past LOADED_MAX.
  // #1405: `request_tool` is loaded with a suggestion, outside the limit of operations.
  const loaded = new Set((input.loadedBefore ?? []).filter((name) => name !== REQUEST_TOOL));
  const budget = Math.min(LOADED_MAX, DECLARED_MAX - fixedCount);
  const ended = (content: string, outcome: OperationSearchOutcome, found: number, load: string[] = []) => ({
    content,
    resultCount: found,
    outcome,
    ...(load.length > 0 && { load }),
  });

  async function search(query: string, limit: number): Promise<AgentToolOutput> {
    const scope = await readOperationSearchScope(deps, auth, {
      roomId: input.roomId,
      agentId: input.agentId,
      agentToolIds,
      byRoutine: input.byRoutine === true,
    });
    if (scope === undefined) throw new Error("The Room of a run was not found");
    if (input.permissionsVersion !== null && scope.permissionsVersion !== input.permissionsVersion) {
      input.onPermissionsChanged(scope.permissionsVersion);
      return ended(PERMISSIONS_CHANGED, "not_available", 0);
    }
    // ADR-0036: a search is a step of the run, as any other call.
    if (!input.step()) return ended(STEP_LIMIT, "limit_reached", 0);
    const available = availableNow(scope, deferred);
    const unavailable = scope.unavailable.map((each) => ({
      name: `${each.prefix}__${operationAlias(each.operation)}`,
      description: each.operation,
      inputSchema: {},
      reason: each.reason,
    }));
    const parsed = parseOperationQuery(query);
    // The limit of a search holds for exact names too: only the first `limit` names are read.
    const selected = parsed.kind === "select" ? parsed.names.slice(0, limit) : [];
    const found =
      parsed.kind === "select"
        ? selected.flatMap((name) => available.filter((each) => each.name === name))
        : rankOperations(parsed.terms, available, limit);
    const missing = selected.filter((name) => !available.some((each) => each.name === name));
    const notAvailable =
      parsed.kind === "select"
        ? unavailable.filter((each) => missing.includes(each.name))
        : rankOperations(parsed.terms, unavailable, NOTICES_MAX);
    const suggested =
      parsed.kind === "select"
        ? []
        : scope.suggested
            // "GitHub" is one word to who types it, two to the split at a capital: both count.
            .filter((each) =>
              [...termsOf(each.name), ...termsOf(each.name.toLowerCase())].some((term) => parsed.terms.includes(term)),
            )
            .slice(0, NOTICES_MAX);

    const fresh = found.filter((each) => !loaded.has(each.name));
    const toLoad = fresh.slice(0, Math.max(0, budget - loaded.size)).map((each) => each.name);
    const overLimit = fresh.length - toLoad.length;
    for (const name of toLoad) loaded.add(name);

    const lines = [
      ...found.map((each) => {
        const state = toLoad.includes(each.name) ? "" : loaded.has(each.name) ? ", already loaded" : ", not loaded";
        return `- ${each.name}: ${firstLine(each.description)} (${needs(each.tool, each.access)}${state})`;
      }),
      ...notAvailable.map((each) => `- ${each.name}: exists, not available in this Room: ${REASONS[each.reason]}.`),
      ...suggested.map(
        (each) =>
          `- The Tool ${each.name} (${each.prefix}) is in the workspace but was not given to you: ask the Owners for it with ${REQUEST_TOOL}, and tell who asked.`,
      ),
      ...missing
        .filter((name) => !notAvailable.some((each) => each.name === name))
        .map((name) => `- ${name}: no operation of yours is named so.`),
    ];
    if (lines.length === 0) {
      return ended(noMatch(scope, available), "none", 0);
    }
    const notes = [
      ...(toLoad.length > 0 ? [LOADED_NOTE] : []),
      ...(overLimit > 0
        ? [`The run reached its limit of ${budget} loaded operations. Already loaded: ${[...loaded].join(", ")}.`]
        : []),
    ];
    const outcome: OperationSearchOutcome =
      toLoad.length > 0
        ? "loaded"
        : overLimit > 0
          ? "limit_reached"
          : notAvailable.length > 0 || suggested.length > 0
            ? "not_available"
            : "none";
    // #1405: a Tool named that the agent lacks loads the request for it, the only way the run learns of the action.
    const loads = suggested.length > 0 ? [...toLoad, REQUEST_TOOL] : toLoad;
    return ended([...lines, ...notes].join("\n"), outcome, found.length, loads);
  }

  return {
    tool: {
      name: FIND_OPERATIONS,
      description:
        "Load operations of your Tools listed in your instructions, so you can call them. Search by words, or load exact names with select:<name>,<name>. What it loads is callable from your next call.",
      parameters: {
        query: {
          description: 'Words of what you want to do ("linear create issue"), or "select:" and exact names, by commas.',
        },
        limit: {
          description: `How many results, ${RESULTS_DEFAULT} by default, ${RESULTS_MAX} at most.`,
          optional: true,
        },
      },
      execute: (args: Record<string, string>) => search(args.query ?? "", resultsLimit(args.limit)),
    },
    // ADR-0167: a deferred operation called by its exact name loads, through the same checks and limit as select:.
    loadByName: (name) => async () => {
      const output = await search(`select:${name}`, 1);
      return output.load?.includes(name) === true
        ? { ...output, content: `Loaded ${name}: call it again to use it.` }
        : output;
    },
  };
}

function resultsLimit(given: string | undefined): number {
  const asked = Number.parseInt(given ?? "", 10);
  return Number.isFinite(asked) && asked > 0 ? Math.min(asked, RESULTS_MAX) : RESULTS_DEFAULT;
}

/** The deferred operations whose Tool still applies in the Room and whose operation it still offers, as read now. */
function availableNow(scope: OperationSearchScope, deferred: DeferredOperation[]) {
  return deferred.flatMap((each) => {
    const tool = scope.tools.find((current) => current.id === each.toolId);
    const operation = tool?.operations.find((current) => current.name === each.operation);
    if (!tool || !operation) return [];
    return [
      {
        name: each.name,
        description: operation.description,
        inputSchema: operation.inputSchema,
        tool,
        access: operation.access === "read" ? ("read" as const) : ("write" as const),
      },
    ];
  });
}

/** Nothing matched: the Tools whose operations the run may load, so the model searches again. */
function noMatch(scope: OperationSearchScope, available: Array<{ tool: RoomTool }>): string {
  const tools = scope.tools.filter((tool) => available.some((each) => each.tool.id === tool.id));
  return [
    "No operation matches. Try other words, or the exact names listed in your instructions. Your Tools:",
    ...tools.map(
      (tool) =>
        `- ${tool.prefix}: ${tool.name}, ${available.filter((each) => each.tool.id === tool.id).length} operations`,
    ),
  ].join("\n");
}

/**
 * #1404 (ADR-0167, D4): what the run's instructions say of the deferred operations: their names by Tool, or above
 * NAMES_LISTED_MAX only each Tool with its count, and how to load them.
 */
export function deferredInstructions(groups: Array<{ prefix: string; operations: string[] }>): string {
  const total = groups.reduce((sum, group) => sum + group.operations.length, 0);
  const listed =
    total <= NAMES_LISTED_MAX
      ? groups.map((group) => `- ${group.prefix}: ${group.operations.join(", ")}`)
      : groups.map((group) => `- ${group.prefix}: ${group.operations.length} operations`);
  return [
    "The operations of these Tools are not loaded yet, to keep each call small. Their names, <prefix>__<operation>:",
    ...listed,
    [
      `To use one, load it with ${FIND_OPERATIONS}: by words, or by exact names with select:<name>,<name>.`,
      "What it loads is callable from your next call. Calling a listed name directly also loads it, for the call after.",
      `At most ${LOADED_MAX} operations load in one reply.`,
    ].join(" "),
  ].join("\n");
}

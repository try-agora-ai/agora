import { randomInt } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput } from "../../ports/agent-runtime.ts";
import type { SearchHit } from "../../ports/library-index.ts";
import { allowsKnowledgeIndexing } from "../billing/index.ts";
import { type RoomLibraryHit, readRoomSearchScope, searchRoomLibrary } from "../library/index.ts";
import { endAgentStep, startAgentStep } from "../rooms/index.ts";
import type { LibrarySource, RetrievedSource } from "./citations.ts";
import { recordToolCall } from "./record-tool-call.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

// #250: `search_library`, the tool of a run that reaches the index only through the Room's Collections (D15 of epic #2;
// Retrieval Tools, in the model). The Tool Gateway (`runTools`) offers it in a Room with a Collection.

export const SEARCH_LIBRARY = "search_library";

/**
 * #319: a period back from now, as Dust's `relativeTimeFrame`: a whole number and a unit, hours, days, weeks, months
 * of 30 days or years of 365 days. Up to four digits: ten thousand years is no cut at all.
 */
const PERIOD = /^([1-9][0-9]{0,3})([hdwmy])$/;
const HOUR_MS = 3_600_000;
const PERIOD_UNIT_MS: Record<string, number> = {
  h: HOUR_MS,
  d: 24 * HOUR_MS,
  w: 7 * 24 * HOUR_MS,
  m: 30 * 24 * HOUR_MS,
  y: 365 * 24 * HOUR_MS,
};

/** The instant `period` goes back to from `now`, or null when it is not a period. */
function periodStart(period: string, now: Date): Date | null {
  const [, count, unit] = PERIOD.exec(period.trim()) ?? [];
  const unitMs = unit === undefined ? undefined : PERIOD_UNIT_MS[unit];
  if (count === undefined || unitMs === undefined) return null;
  return new Date(now.getTime() - Number(count) * unitMs);
}

/** What the run tells the model when it can search: how to mark what it cites (D15 of epic #2), and when to search. */
export const CITATION_INSTRUCTIONS = [
  `You can search the documents of this Room with the tool ${SEARCH_LIBRARY}. Each chunk it returns has a ref.`,
  "When your reply uses a chunk, cite it right after the sentence it supports, as :cite[ref], or :cite[ref1,ref2]",
  "for several. Cite only refs the tool gave you in this conversation, and never write a citation another way.",
  // #315: as Dust's guidelines, what to do before stating something of the sources and when they do not have it.
  `Before you state anything that should come from the Room's documents, search them with ${SEARCH_LIBRARY}.`,
  "When the search does not bring the answer, say that you did not find it in the Room's Collections, and do not",
  "make it up.",
].join(" ");

/**
 * #305: what a tool gives back once the Room's permissions changed during the generation. Fixed, and nothing of the
 * Room: the model is not called again, and the reply is generated anew.
 */
const PERMISSIONS_CHANGED = "The Room's permissions changed while you worked: nothing was searched.";

/**
 * #307, G2: what the model reads, last, when the index gave back chunks none of the Room's Collections covers: they
 * are left out, and it is told so, fixed and with nothing of them, so it does not take their absence for an answer.
 */
const RESULTS_UNAVAILABLE = "Some results are unavailable in this Room and were left out.";

/**
 * ADR-0159 (#1350): what the model reads, last, when the workspace stopped indexing at its plan's limit of indexed
 * knowledge, so it does not take a document's absence for an answer. Fixed, and nothing of which documents.
 */
const INDEXING_STOPPED =
  "This workspace reached its plan's limit of indexed knowledge: documents added or changed since are not in this search.";

/** A short ref, as Dust gives its chunks: three letters or digits, few tokens for the model to copy. */
const REF_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const newRef = () => Array.from({ length: 3 }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join("");

const KIND_OF_SOURCE: Record<SearchHit["sourceKind"], LibrarySource["sourceKind"]> = {
  notion: "notion",
  google_drive: "google_drive",
  upload: "file",
};

/** The file a file's document is: the Connectors key it `file_<id>` (#246). */
const fileIdOf = (hit: SearchHit): string | null => {
  if (hit.sourceKind !== "upload") return null;
  const id = hit.documentId.startsWith("file_") ? hit.documentId.slice("file_".length) : "";
  return id === "" ? null : id;
};

/**
 * The address a citation opens, only when it is an http(s) one: the web opens it on a click, and reads the event by
 * a contract that refuses anything else.
 */
function webAddressOf(url: string | null): string | null {
  if (url === null || !URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  return protocol === "https:" || protocol === "http:" ? url : null;
}

export const quoted = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/**
 * #319: the opening tag of a chunk: its ref and title, the kind of its source, when its document last changed there,
 * and where it is, its Connection and the titles of its ancestors. A Connection or a path the hit lacks is left out.
 */
function chunkTag(ref: string, kind: LibrarySource["sourceKind"], hit: RoomLibraryHit): string {
  const attributes = [
    `ref="${ref}"`,
    `title="${quoted(hit.title)}"`,
    `source="${kind}"`,
    `updated="${hit.updatedAt.toISOString()}"`,
    ...(hit.connection === null ? [] : [`connection="${quoted(hit.connection)}"`]),
    ...(hit.path.length === 0 ? [] : [`path="${quoted(hit.path.join(" / "))}"`]),
  ];
  return `<chunk ${attributes.join(" ")}>`;
}

/**
 * `search_library`. Each call reads the Room's Collections again, so one unlinked during the run is gone from the next
 * call. Each chunk returned gets a ref unique in the run, kept in `received` with the chunk.
 *
 * `step` is asked before each call: a call to a tool is a step of the run's limits (ADR-0036), and a no means the run
 * reached one, so the tool does not run. #319: each search asks for `topK` chunks, and an optional `period` back from
 * the clock cuts it to the documents changed in it, in the Core's filter.
 *
 * #305: before that, each call compares the version of the Room's permissions with the one the generation began with
 * (`permissionsVersion`, G0), read from the Postgres. Another one, and the tool does not run: it gives back a fixed
 * notice, and `onPermissionsChanged` hears it, so the generation stops before calling the model again. A run begun
 * before #305 has no version and is not compared.
 *
 * #307, G2: the version is read with the Room's Collections, in one snapshot, and the search sees only those. Each
 * chunk goes to the model and to `received` labelled with the Collections that cover it; a chunk none covers does not
 * reach the model, which reads a fixed notice instead, and `dropped` counts it for the span and the metric.
 */
export function searchTool(
  deps: Pick<Deps, "db" | "logger" | "libraryIndex" | "redis" | "clock" | "billing">,
  auth: AuthContext,
  input: RunToolsInput,
  /** The Tools of the run's agent version, read with the scope as the operations read it. */
  agentToolIds: string[],
): AgentTool[] {
  const refs = new Set(input.received.map((source) => source.ref));
  const uniqueRef = () => {
    for (;;) {
      const ref = newRef();
      if (!refs.has(ref)) {
        refs.add(ref);
        return ref;
      }
    }
  };
  // #320: the Room's readers see the agent searching while a search runs. Searches of the run at once share one step,
  // from the first to start to the last to end.
  let searches = 0;
  const { roomId, agentId, runId } = input;
  let searchStep = { roomId, agentId, runId, step: "searching_library" as const, startedAtMs: 0 };
  const searchLibrary: AgentTool = {
    name: SEARCH_LIBRARY,
    description:
      "Searches the documents of the Collections of this Room and returns the chunks closest to the query, each " +
      "with a ref to cite it by, the date its document last changed at its source, and where it is. Ask in the words " +
      "the documents would use.",
    parameters: {
      query: { description: "What to look for, in a sentence or a few words." },
      period: {
        description:
          "Only documents changed at their source within this period before now: a number and a unit, h for hours, " +
          "d for days, w for weeks, m for months, y for years (24h, 7d, 2w, 3m, 1y). Leave it out to search every date.",
        optional: true,
      },
    },
    async execute(args: Record<string, string>): Promise<AgentToolOutput> {
      const startedAt = performance.now();
      const logged = async (output: AgentToolOutput, outcome: string): Promise<AgentToolOutput> => {
        // ADR-0014: the tool, its duration and how many chunks came; never the query, a title, a date, a place nor a
        // chunk.
        deps.logger.info("run tool called", {
          runId: toPublicId("run", input.runId),
          tool: SEARCH_LIBRARY,
          durationMs: Math.round(performance.now() - startedAt),
          resultCount: output.resultCount,
          // #307: the chunks G2 left out, a count.
          ...(output.dropped !== undefined && { droppedCount: output.dropped }),
          outcome,
        });
        await recordToolCall(deps, auth, {
          runId: input.runId,
          kind: "search",
          toolId: null,
          operation: null,
          outcome,
        });
        return output;
      };
      // #307: the version and the Collections it searches are read together, so the search sees exactly the version
      // compared here (G2).
      const scope = await readRoomSearchScope(deps, auth, { ...input, agentToolIds });
      // The run points at its Room by a foreign key, and Rooms are never deleted (ADR-0024).
      if (scope === undefined) throw new Error("The Room of a run was not found");
      if (input.permissionsVersion !== null && scope.permissionsVersion !== input.permissionsVersion) {
        input.onPermissionsChanged(scope.permissionsVersion);
        return logged({ content: PERMISSIONS_CHANGED, resultCount: 0 }, "permissions_changed");
      }
      if (!input.step()) {
        return logged({ content: "The run reached its limit: no search was made.", resultCount: 0 }, "limit_reached");
      }
      const period = args.period?.trim() ?? "";
      const updatedAfter = period === "" ? undefined : periodStart(period, deps.clock.now());
      if (updatedAfter === null) {
        return logged(
          {
            content:
              "The period is not valid: write a number and a unit, as 7d or 2w, or leave it out. No search was made.",
            resultCount: 0,
          },
          "invalid_period",
        );
      }
      const search = { topK: input.topK, cutByTime: updatedAfter !== undefined };
      // Counted before the wait, so a search starting meanwhile joins this step instead of starting another.
      searches++;
      if (searches === 1) {
        searchStep = { ...searchStep, startedAtMs: deps.clock.now().getTime() };
        await startAgentStep(deps, searchStep);
      }
      let searched: Awaited<ReturnType<typeof searchRoomLibrary>>;
      try {
        searched = await searchRoomLibrary(deps, auth, {
          query: args.query ?? "",
          topK: input.topK,
          updatedAfter,
          scope,
        });
      } finally {
        searches--;
        if (searches === 0) await endAgentStep(deps, searchStep);
      }
      if (searched.kind === "no_collection") {
        return logged(
          { content: "No content available: the Room has no Collection now.", resultCount: 0, search },
          "no_collection",
        );
      }
      const { dropped } = searched;
      const notice = [
        ...(dropped > 0 ? [RESULTS_UNAVAILABLE] : []),
        ...((await allowsKnowledgeIndexing(deps, auth)) ? [] : [INDEXING_STOPPED]),
      ];
      if (searched.hits.length === 0) {
        const content = (dropped > 0 ? notice : ["Nothing was found.", ...notice]).join("\n\n");
        return logged({ content, resultCount: 0, search, dropped }, "empty");
      }
      const chunks = searched.hits.map((hit) => {
        const source: RetrievedSource = {
          ref: uniqueRef(),
          sourceKind: KIND_OF_SOURCE[hit.sourceKind],
          title: hit.title,
          sourceUrl: webAddressOf(hit.sourceUrl),
          fileId: fileIdOf(hit),
          snippet: hit.text,
          documentId: hit.documentId,
          dataSourceId: hit.dataSourceId,
          collectionIds: hit.collectionIds,
          parents: hit.parents,
        };
        input.received.push(source);
        return `${chunkTag(source.ref, source.sourceKind, hit)}\n${hit.text}\n</chunk>`;
      });
      return logged(
        { content: [...chunks, ...notice].join("\n\n"), resultCount: chunks.length, search, dropped },
        "found",
      );
    },
  };
  return [searchLibrary];
}

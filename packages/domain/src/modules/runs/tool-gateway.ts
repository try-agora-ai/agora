import { randomInt } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput } from "../../ports/agent-runtime.ts";
import type { SearchHit } from "../../ports/library-index.ts";
import { hasRoomCollections, searchRoomLibrary } from "../library/index.ts";
import { endAgentStep, startAgentStep } from "../rooms/index.ts";
import type { RetrievedSource } from "./citations.ts";

// #250: the Tool Gateway, small for now: it builds the tools of a run. The only one is `search_library` (D15 of epic
// #2), which reaches the index only through the Room's Collections (Retrieval Tools, in the model).

const SEARCH_LIBRARY = "search_library";

/** How many chunks a search gives the model: enough to answer, few enough for the context. A starting value. */
const SEARCH_TOP_K = 8;

/** What the run tells the model when it can search: how to mark what it cites (D15 of epic #2), and when to search. */
const CITATION_INSTRUCTIONS = [
  `You can search the documents of this Room with the tool ${SEARCH_LIBRARY}. Each chunk it returns has a ref.`,
  "When your reply uses a chunk, cite it right after the sentence it supports, as :cite[ref], or :cite[ref1,ref2]",
  "for several. Cite only refs the tool gave you in this conversation, and never write a citation another way.",
  // #315: as Dust's guidelines, what to do before stating something of the sources and when they do not have it.
  `Before you state anything that should come from the Room's documents, search them with ${SEARCH_LIBRARY}.`,
  "When the search does not bring the answer, say that you did not find it in the Room's Collections, and do not",
  "make it up.",
].join(" ");

/** A short ref, as Dust gives its chunks: three letters or digits, few tokens for the model to copy. */
const REF_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const newRef = () => Array.from({ length: 3 }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join("");

const KIND_OF_SOURCE: Record<SearchHit["sourceKind"], RetrievedSource["sourceKind"]> = {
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

const quoted = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** The tools of a run, and what its instructions gain with them; none in a Room without a Collection. */
export type RunTools = { tools: AgentTool[]; instructions: string | null };

/**
 * The tools of the run of `run.roomId`, decided as its model's turn starts: `search_library` only when the Room has a
 * Collection. Each call reads the Room's Collections again, so one unlinked during the run is gone from the next
 * call. Each chunk returned gets a ref unique in the run, kept in `received` with the chunk.
 *
 * `step` is asked before each call: a call to a tool is a step of the run's limits (ADR-0036), and a no means the run
 * reached one, so the tool does not run.
 */
export async function runTools(
  deps: Pick<Deps, "db" | "logger" | "libraryIndex" | "redis" | "clock">,
  auth: AuthContext,
  input: { runId: string; roomId: string; agentId: string; received: RetrievedSource[]; step: () => boolean },
): Promise<RunTools> {
  if (!(await hasRoomCollections(deps.db, auth, input.roomId))) return { tools: [], instructions: null };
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
      "with a ref to cite it by. Ask in the words the documents would use.",
    parameters: { query: { description: "What to look for, in a sentence or a few words." } },
    async execute(args): Promise<AgentToolOutput> {
      const startedAt = performance.now();
      const logged = (output: AgentToolOutput, outcome: string): AgentToolOutput => {
        // ADR-0014: the tool, its duration and how many chunks came; never the query, a title nor a chunk.
        deps.logger.info("run tool called", {
          runId: toPublicId("run", input.runId),
          tool: SEARCH_LIBRARY,
          durationMs: Math.round(performance.now() - startedAt),
          resultCount: output.resultCount,
          outcome,
        });
        return output;
      };
      if (!input.step()) {
        return logged({ content: "The run reached its limit: no search was made.", resultCount: 0 }, "limit_reached");
      }
      // Counted before the wait, so a search starting meanwhile joins this step instead of starting another.
      searches++;
      if (searches === 1) {
        searchStep = { ...searchStep, startedAtMs: deps.clock.now().getTime() };
        await startAgentStep(deps, searchStep);
      }
      let searched: Awaited<ReturnType<typeof searchRoomLibrary>>;
      try {
        searched = await searchRoomLibrary(deps, auth, {
          roomId: input.roomId,
          query: args.query ?? "",
          topK: SEARCH_TOP_K,
        });
      } finally {
        searches--;
        if (searches === 0) await endAgentStep(deps, searchStep);
      }
      if (searched.kind === "no_collection") {
        return logged(
          { content: "No content available: the Room has no Collection now.", resultCount: 0 },
          "no_collection",
        );
      }
      if (searched.hits.length === 0) return logged({ content: "Nothing was found.", resultCount: 0 }, "empty");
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
        };
        input.received.push(source);
        return `<chunk ref="${source.ref}" title="${quoted(source.title)}" source="${source.sourceKind}">\n${hit.text}\n</chunk>`;
      });
      return logged({ content: chunks.join("\n\n"), resultCount: chunks.length }, "found");
    },
  };
  return { tools: [searchLibrary], instructions: CITATION_INSTRUCTIONS };
}

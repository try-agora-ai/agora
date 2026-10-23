import { randomInt } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput } from "../../ports/agent-runtime.ts";
import type { SearchHit } from "../../ports/library-index.ts";
import { hasRoomCollections, searchRoomLibrary } from "../library/index.ts";
import { findPermissionsVersion } from "../rooms/index.ts";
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

/**
 * #305: what a tool gives back once the Room's permissions changed during the generation. Fixed, and nothing of the
 * Room: the model is not called again, and the reply is generated anew.
 */
const PERMISSIONS_CHANGED = "The Room's permissions changed while you worked: nothing was searched.";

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
 *
 * #305: before that, each call compares the version of the Room's permissions with the one the generation began with
 * (`permissionsVersion`, G0), read from the Postgres. Another one, and the tool does not run: it gives back a fixed
 * notice, and `onPermissionsChanged` hears it, so the generation stops before calling the model again. A run begun
 * before #305 has no version and is not compared.
 */
export async function runTools(
  deps: Pick<Deps, "db" | "logger" | "libraryIndex">,
  auth: AuthContext,
  input: {
    runId: string;
    roomId: string;
    received: RetrievedSource[];
    step: () => boolean;
    permissionsVersion: number | null;
    onPermissionsChanged: (current: number) => void;
  },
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
      if (input.permissionsVersion !== null) {
        const current = await findPermissionsVersion(deps.db, auth, input.roomId);
        // The run points at its Room by a foreign key, and Rooms are never deleted (ADR-0024).
        if (current === undefined) throw new Error("The Room of a run was not found");
        if (current !== input.permissionsVersion) {
          input.onPermissionsChanged(current);
          return logged({ content: PERMISSIONS_CHANGED, resultCount: 0 }, "permissions_changed");
        }
      }
      if (!input.step()) {
        return logged({ content: "The run reached its limit: no search was made.", resultCount: 0 }, "limit_reached");
      }
      const searched = await searchRoomLibrary(deps, auth, {
        roomId: input.roomId,
        query: args.query ?? "",
        topK: SEARCH_TOP_K,
      });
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

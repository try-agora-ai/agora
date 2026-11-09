import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput } from "../../ports/agent-runtime.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import {
  findPermissionsVersion,
  listMessageAuthorsUpTo,
  listMessagesBetween,
  type RoomMessage,
  searchRoomMessages,
} from "../rooms/index.ts";
import { checkRunContext } from "./run-context.ts";
import { findRun } from "./runs.repo.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

// #986 (ADR-0110): the tools that reach the Room's own log beyond what fit in the run's context. Only the run's Room,
// only up to its request, by the Postgres text search; each message labelled with its Room and checked by G1
// (ADR-0059) before the model reads it.

const SEARCH_ROOM_HISTORY = "search_room_history";
const READ_ROOM_MESSAGES = "read_room_messages";

/** Told the model when its context does not hold the whole Room, as the line of a cut history points at the tools. */
export const HISTORY_INSTRUCTIONS = [
  "Older messages of this Room are not all in this conversation. Before you say something was not said, search them",
  `with ${SEARCH_ROOM_HISTORY}, and read the messages around a result with ${READ_ROOM_MESSAGES}. Each message has`,
  "its seq and date: cite them as (message #seq, date).",
].join(" ");

/** The caps of the issue: 20 messages a search, 40 a range, and the characters of each and of a range. */
const MOST_FOUND = 20;
const MOST_IN_RANGE = 40;
const FOUND_CHARACTERS = 1_000;
const RANGE_MESSAGE_CHARACTERS = 4_000;
const RANGE_CHARACTERS = 24_000;
/** The words of a query searched at most: a sentence's worth. */
const MOST_WORDS = 12;

const DAY_MS = 24 * 3_600_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day as `YYYY-MM-DD`, its start in UTC; null when it is not one. Every time of the run is in UTC. */
function dayStart(day: string): Date | null {
  if (!DAY.test(day)) return null;
  const start = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== day ? null : start;
}

/** The words of a query, lowercase, letters and digits only: the text search reads nothing else from it. */
const wordsOf = (query: string) =>
  [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, MOST_WORDS);

/** A whole number written by the model, or null. */
const seqOf = (value: string | undefined) =>
  value !== undefined && /^\d{1,15}$/.test(value.trim()) ? Number(value) : null;

const quoted = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** A message's own text cannot close its tag. */
const inert = (text: string) => text.replace(/<\/message/gi, "<\\/message");

/**
 * `search_room_history` and `read_room_messages`, offered by the Tool Gateway only when the run's context left older
 * messages of its Room out (#984): otherwise there is nothing more to reach. Each call is a step of the run's limits
 * (ADR-0036). What the model asked and what it read never reach a log (ADR-0014).
 */
export async function roomHistoryTools(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: RunToolsInput & { agentVersionId: string },
): Promise<AgentTool[]> {
  const run = await findRun(deps.db, auth, input.runId);
  // The tools are built for a run that exists: the generation just read it.
  if (!run) throw new Error("The run of its tools was not found");
  const upTo = run.triggerSeq;
  const { roomId } = input;

  const call = async (tool: string, work: () => Promise<{ output: AgentToolOutput; outcome: string }>) => {
    const startedAt = performance.now();
    const checked = async () => {
      // ADR-0056: check G0 before every call, even when the tools were built with an earlier permissions snapshot.
      const version = await findPermissionsVersion(deps.db, auth, roomId);
      if (version === undefined) throw new Error("The Room of a run was not found");
      if (input.permissionsVersion !== null && version !== input.permissionsVersion) {
        input.onPermissionsChanged(version);
        return {
          output: {
            content: "The Room's permissions changed while you worked: nothing was read.",
            resultCount: 0,
          },
          outcome: "permissions_changed",
        };
      }
      return input.step()
        ? work()
        : {
            output: { content: "The run reached its limit: nothing was read.", resultCount: 0 },
            outcome: "limit_reached",
          };
    };
    const { output, outcome } = await checked();
    // ADR-0014: the tool, its duration, how many messages and how it ended; never the query, a name nor a message.
    deps.logger.info("run tool called", {
      runId: toPublicId("run", input.runId),
      tool,
      durationMs: Math.round(performance.now() - startedAt),
      resultCount: output.resultCount,
      outcome,
    });
    return { ...output, recall: true as const };
  };

  /** The messages as the model reads them, by name, after G1 checked each is of the run's Room. */
  const shown = async (messages: RoomMessage[], characters: number) => {
    checkRunContext(
      { roomId, agentVersionId: input.agentVersionId },
      messages.map((message) => ({ origin: { kind: "room", roomId: message.roomId }, text: message.text })),
    );
    const names = new Map<string, string>();
    const of = (type: "user" | "agent") => [
      ...new Set(messages.flatMap(({ author }) => (author.type === type ? [author.id] : []))),
    ];
    for (const [id, name] of await findPeopleNamesEverInWorkspace(deps.db, auth, of("user"))) names.set(id, name);
    for (const [id, agent] of await findAgentSummaries(deps.db, auth, of("agent"))) names.set(id, agent.name);
    return messages.map((message) => {
      const author = (message.author.type === "system" ? undefined : names.get(message.author.id)) ?? "Someone";
      const text =
        message.text.length > characters
          ? `${message.text.slice(0, characters)} [cut${characters === FOUND_CHARACTERS ? `: read it with ${READ_ROOM_MESSAGES}` : ""}]`
          : message.text;
      const tag = `<message seq="${message.seq}" at="${message.createdAt.toISOString()}" author="${quoted(author)}" room="${toPublicId("room", message.roomId)}">`;
      return `${tag}\n${inert(text)}\n</message>`;
    });
  };

  /** The authors of the Room whose name is `name`, any case; none when nobody of that name wrote in it. */
  const authorsNamed = async (name: string) => {
    const authors = await listMessageAuthorsUpTo(deps.db, auth, { roomId, upTo });
    const wanted = name.trim().toLowerCase();
    const people = await findPeopleNamesEverInWorkspace(
      deps.db,
      auth,
      authors.flatMap((author) => (author.type === "user" ? [author.id] : [])),
    );
    const agents = await findAgentSummaries(
      deps.db,
      auth,
      authors.flatMap((author) => (author.type === "agent" ? [author.id] : [])),
    );
    return authors.filter(
      (author) =>
        (author.type === "user" ? people.get(author.id) : agents.get(author.id)?.name)?.trim().toLowerCase() === wanted,
    );
  };

  const search: AgentTool = {
    name: SEARCH_ROOM_HISTORY,
    description:
      "Searches the older messages of this Room, up to the message that asked you, for the words of the query, and " +
      "returns the most relevant, each with its seq, date and author. A word also finds the words it starts.",
    parameters: {
      query: { description: "The words to look for." },
      from: { description: "Only messages written on or after this day, as YYYY-MM-DD.", optional: true },
      to: { description: "Only messages written on or before this day, as YYYY-MM-DD.", optional: true },
      author: { description: "Only messages of the person or agent of this name.", optional: true },
    },
    execute: (args: Record<string, string>) =>
      call(SEARCH_ROOM_HISTORY, async () => {
        const nothing = (content: string, outcome: string) => ({ output: { content, resultCount: 0 }, outcome });
        const from = args.from?.trim() ? dayStart(args.from.trim()) : undefined;
        const to = args.to?.trim() ? dayStart(args.to.trim()) : undefined;
        if (from === null || to === null || (from !== undefined && to !== undefined && from > to)) {
          return nothing(
            "The dates are not valid: write them as YYYY-MM-DD, or leave them out. Nothing was searched.",
            "invalid_dates",
          );
        }
        const words = wordsOf(args.query ?? "");
        if (words.length === 0) return nothing("The query has no word to look for. Nothing was searched.", "no_words");
        const name = args.author?.trim() ?? "";
        const authors = name === "" ? undefined : await authorsNamed(name);
        if (authors?.length === 0) {
          return nothing(`No one named ${name} wrote in this Room. Nothing was searched.`, "unknown_author");
        }
        const found = await searchRoomMessages(deps.db, auth, {
          roomId,
          upTo,
          words,
          from,
          before: to === undefined ? undefined : new Date(to.getTime() + DAY_MS),
          authors,
          limit: MOST_FOUND + 1,
        });
        if (found.length === 0) return nothing("Nothing was found.", "empty");
        const messages = await shown(found.slice(0, MOST_FOUND), FOUND_CHARACTERS);
        const more =
          found.length > MOST_FOUND
            ? [`More messages matched: only the first ${MOST_FOUND} are shown. Narrow the query or the dates.`]
            : [];
        return {
          output: { content: [...messages, ...more].join("\n\n"), resultCount: messages.length },
          outcome: "found",
        };
      }),
  };

  const read: AgentTool = {
    name: READ_ROOM_MESSAGES,
    description:
      "Reads the messages of this Room from one seq to another, in order, up to the message that asked you: the " +
      `messages around one a search found. At most ${MOST_IN_RANGE} at a time.`,
    parameters: {
      from_seq: { description: "The seq of the first message to read." },
      to_seq: { description: "The seq of the last message to read." },
    },
    execute: (args: Record<string, string>) =>
      call(READ_ROOM_MESSAGES, async () => {
        const from = seqOf(args.from_seq);
        const to = seqOf(args.to_seq);
        if (from === null || to === null || from > to) {
          return {
            output: {
              content:
                "The range is not valid: from_seq and to_seq are whole numbers, from_seq not after to_seq. Nothing was read.",
              resultCount: 0,
            },
            outcome: "invalid_range",
          };
        }
        const listed =
          from > upTo
            ? []
            : await listMessagesBetween(deps.db, auth, {
                roomId,
                from,
                to: Math.min(to, upTo),
                limit: MOST_IN_RANGE + 1,
              });
        if (listed.length === 0) return { output: { content: "Nothing was found.", resultCount: 0 }, outcome: "empty" };
        const blocks = await shown(listed.slice(0, MOST_IN_RANGE), RANGE_MESSAGE_CHARACTERS);
        // Whole messages only, up to the range's characters; the first always goes.
        let characters = 0;
        const kept = blocks.filter((block, index) => {
          characters += block.length;
          return index === 0 || characters <= RANGE_CHARACTERS;
        });
        const next = listed[kept.length];
        const rest = next === undefined ? [] : [`The range holds more messages: read on from seq ${next.seq}.`];
        return { output: { content: [...kept, ...rest].join("\n\n"), resultCount: kept.length }, outcome: "found" };
      }),
  };

  return [search, read];
}

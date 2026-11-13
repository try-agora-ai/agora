import type { WorkSearchResponse } from "@agora/contracts";
import { Bot, Hash, MessageSquare, Search, Sparkles, X } from "lucide-react";
import type { Ref } from "react";
import { Badge } from "@/components/ui/badge";
import type { AskableAgent, AskOffer } from "@/lib/ask-agent.ts";
import { plainPreview } from "@/lib/plain-preview.ts";
import { Shortcut, searchKeys } from "./shortcut.tsx";

const RESULT_CLASS =
  "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-13 leading-5 text-sidebar-foreground hover:bg-sidebar-accent focus-visible:bg-sidebar-accent focus-visible:outline-none [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0";
const GROUP_LABEL =
  "flex items-center justify-between pt-3 pb-1 text-xs leading-normal font-normal text-sidebar-foreground";

/** The keyboard and collapsed navigation focus the same mounted search field. */
export function focusWorkSearch() {
  document.querySelectorAll<HTMLInputElement>('.app-sidebar input[aria-label="Search Work"]').forEach((field) => {
    field.focus();
  });
}

/**
 * Prototype: Work / WorkSearchField (work-search.tsx). The search of Work at the top of the sidebar, with the hint of
 * Ctrl+K while it is empty; Escape and the X clear it.
 */
export function WorkSearchField({
  value,
  onChange,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="flex h-8 items-center gap-3 rounded-md bg-sidebar-accent px-2 text-sidebar-foreground focus-within:outline-2 focus-within:outline-sidebar-ring focus-within:-outline-offset-2">
      <Search aria-hidden className="size-4 shrink-0 opacity-75" />
      <input
        ref={ref}
        type="search"
        aria-label="Search Work"
        aria-keyshortcuts="Control+K Meta+K"
        placeholder="Search Work…"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onChange("");
        }}
        className="min-w-0 flex-1 bg-transparent text-13 leading-5 outline-none placeholder:text-sidebar-foreground/64 [&::-webkit-search-cancel-button]:hidden"
      />
      {value === "" ? (
        <Shortcut keys={searchKeys()} className="w-10 shrink-0 px-0 text-center" />
      ) : (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="grid size-6 shrink-0 place-items-center rounded hover:bg-sidebar-border"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * Prototype: Work / WorkSearchResults (work-search.tsx). What the search found, in place of the sidebar's list: the
 * Rooms by name and the messages, each with its Room, its author and the part of it that matched.
 */
export function WorkSearchResults({
  results,
  query,
  onOpenRoom,
  ask = { kind: "none" },
  onPickAgent,
  onAsk,
  onSeeAllMessages,
}: {
  results: WorkSearchResponse | "failed" | null;
  query: string;
  onOpenRoom: (roomId: string) => void;
  /** "Ask Atlas: …": the agent to ask, or the agents to pick from while the name is typed. */
  ask?: AskOffer;
  onPickAgent?: (agent: AskableAgent) => void;
  onAsk?: (agent: AskableAgent, text: string) => void;
  /** ADR-0125: the search page, with this query and more results. */
  onSeeAllMessages?: () => void;
}) {
  const found = results !== null && results !== "failed" ? results : null;
  const total = found === null ? 0 : found.rooms.length + found.messages.length;
  return (
    <section aria-label="Work search results" className="flex flex-col">
      {ask.kind === "ask" && onAsk && (
        <section aria-label="Ask an agent" className="pb-2">
          <button type="button" className={RESULT_CLASS} onClick={() => onAsk(ask.agent, ask.text)}>
            {ask.agent.metis ? <Sparkles aria-hidden /> : <Bot aria-hidden />}
            <span className="min-w-0 break-words">
              <span className="font-medium">{`Ask ${ask.agent.name}`}</span>
              {ask.text !== "" && <span className="text-sidebar-foreground/64">{` · ${ask.text}`}</span>}
            </span>
          </button>
        </section>
      )}
      {ask.kind === "pick" && onPickAgent && (
        <section aria-label="Ask an agent" className="pb-2">
          <h2 className={GROUP_LABEL}>Ask</h2>
          {ask.agents.map((agent) => (
            <button key={agent.id} type="button" className={RESULT_CLASS} onClick={() => onPickAgent(agent)}>
              {agent.metis ? <Sparkles aria-hidden /> : <Bot aria-hidden />}
              <span className="min-w-0 font-medium break-words">{`Ask ${agent.name}…`}</span>
            </button>
          ))}
        </section>
      )}
      <p role="status" className="text-11 leading-4 text-sidebar-foreground/64">
        {results === null
          ? "Searching…"
          : found === null
            ? ""
            : `${total === 0 ? "No" : total} result${total === 1 ? "" : "s"}`}
      </p>
      {results === "failed" && (
        <p role="alert" className="text-xs leading-normal text-sidebar-foreground">
          Couldn't search. Try again.
        </p>
      )}
      {found !== null && total === 0 && (
        <p className="pt-1 text-xs leading-normal text-sidebar-foreground/64">
          {`No Rooms or messages match “${query.trim()}” in this workspace.`}
        </p>
      )}
      {found !== null && found.rooms.length > 0 && (
        <section aria-label="Rooms results">
          <h2 className={GROUP_LABEL}>
            Rooms<span className="text-sidebar-foreground/64">{found.rooms.length}</span>
          </h2>
          {found.rooms.map((room) => (
            <button key={room.id} type="button" className={RESULT_CLASS} onClick={() => onOpenRoom(room.id)}>
              <Hash aria-hidden />
              <span className="min-w-0 font-medium break-words">{room.name}</span>
              {/* #711: an archived Room opens read-only; the badge says so before. */}
              {room.archived && <Badge variant="outline">Archived</Badge>}
            </button>
          ))}
        </section>
      )}
      {found !== null && found.messages.length > 0 && (
        <section aria-label="Messages results">
          <h2 className={GROUP_LABEL}>
            Messages<span className="text-sidebar-foreground/64">{found.messages.length}</span>
          </h2>
          {found.messages.map((message) => (
            <button
              key={`${message.roomId}:${message.seq}`}
              type="button"
              className={RESULT_CLASS}
              onClick={() => onOpenRoom(message.roomId)}
            >
              <MessageSquare aria-hidden />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-1.5">
                  <span className="font-medium break-words">{message.roomName}</span>
                  {message.roomArchived && <Badge variant="outline">Archived</Badge>}
                </span>
                <span className="text-11 leading-4 text-sidebar-foreground/64"> {message.author.name}</span>
                <span className="line-clamp-2 text-xs leading-normal break-words">
                  {" "}
                  {plainPreview(message.snippet)}
                </span>
              </span>
            </button>
          ))}
        </section>
      )}
      {found !== null && onSeeAllMessages && (
        <button type="button" className={`${RESULT_CLASS} mt-1 text-sidebar-foreground/80`} onClick={onSeeAllMessages}>
          <Search aria-hidden />
          <span>Search all messages, with filters</span>
        </button>
      )}
    </section>
  );
}

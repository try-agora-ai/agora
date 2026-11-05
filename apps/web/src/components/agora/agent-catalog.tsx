import type { AgentResponse, AgentRoomsResponse } from "@agora/contracts";
import { Bot, ChevronDown, Sparkles } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type AgentRefusal,
  type ApiClient,
  type ApiFailure,
  archiveAgent,
  fetchAgentRooms,
  fetchAgents,
  restoreAgent,
} from "@/lib/api.ts";
import { listMemory, useRemembered } from "@/lib/list-memory.ts";
import { AGENT_TABS, AgentList, type AgentTab } from "./agent-list.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { MenuItem } from "./menu-item.tsx";
import { RestoreWithNameDialog } from "./restore-name-dialog.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** #431: New agent and Edit open the agent's editor, a page of its own; #763, New agent ▾ With Metis or From scratch. */
  onNew: (withMetis: boolean) => void;
  /** #429: an agent opens its page. */
  onOpen: (agent: AgentResponse) => void;
  onEdit: (agent: AgentResponse) => void;
};

type Catalog = { agents: AgentResponse[]; canCreate: boolean };

type ChangeResult = Awaited<ReturnType<typeof archiveAgent>>;

const matches = (agent: AgentResponse, query: string) => {
  const needle = query.trim().toLocaleLowerCase();
  return (
    needle === "" ||
    agent.name.toLocaleLowerCase().includes(needle) ||
    agent.description.toLocaleLowerCase().includes(needle)
  );
};

const byName = (a: AgentResponse, b: AgentResponse) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** "A, B and C". */
const listOf = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * What archiving does, naming the Rooms the agent is in that the person is a member of and counting the others, which
 * the person does not see (#16, #17). Before the Rooms are read, or if reading fails, it says the same without names.
 */
function archiveConsequence(rooms: AgentRoomsResponse | null): string {
  const keeps = "It stays in those Rooms, marked Archived, and restoring it brings it back in the same Rooms.";
  if (rooms === null) return `It stops answering mentions in the Rooms it is in. ${keeps}`;
  if (rooms.rooms.length === 0 && rooms.otherRooms === 0) {
    return "It isn't in any Room. Restoring it brings it back to the catalog as it was.";
  }
  const others =
    rooms.otherRooms === 0
      ? []
      : [`${rooms.otherRooms} other ${rooms.otherRooms === 1 ? "Room" : "Rooms"} you're not in`];
  return `It stops answering mentions in ${listOf([...rooms.rooms.map((room) => room.name), ...others])}. ${keeps}`;
}

// #476: the catalog of agents as it showed last, at once on the next visit, while it is read again.
const remembered = listMemory<Catalog>();

/**
 * Library → Agents (#16), as the Library list of agora-design-system#8 draws it (#423, #424): the agents of the
 * workspace in two filters, Workspace and Archived, with search by name and description; each agent opens its page
 * (#429). Anyone in the workspace sees it;
 * "New agent", "Edit", "Archive" and "Restore" show only to who may use them, and the API decides again.
 */
export function AgentCatalog({ client, failureText, onSignedOut, banner, onNew, onOpen, onEdit }: Props) {
  const [catalog, setCatalog] = useRemembered(remembered);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<AgentTab>("Workspace");
  const [query, setQuery] = useState("");
  const [archiving, setArchiving] = useState<AgentResponse | null>(null);
  /** The Rooms of the agent being archived, once read (#17); `null` while reading or when it failed. */
  const [archivingRooms, setArchivingRooms] = useState<(AgentRoomsResponse & { agentId: string }) | null>(null);
  const [renaming, setRenaming] = useState<AgentResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgents(client, signal), [client]),
    (agents) => {
      if (agents.ok) {
        setCatalog(agents.value);
        setLoadError(null);
      } else if (agents.failure === "unauthenticated") onSignedOut();
      else setLoadError(failureText(agents.failure));
    },
  );

  function replace(agent: AgentResponse) {
    setCatalog((current) =>
      current === null
        ? current
        : { ...current, agents: [...current.agents.filter((other) => other.id !== agent.id), agent].sort(byName) },
    );
  }

  /** The message of a failed change, or `null` when it went through and the list has the new agent. */
  function settle(result: ChangeResult | AgentRefusal): string | null {
    if (result.ok) {
      replace(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
  }

  function confirmArchive(agent: AgentResponse) {
    setActionError(null);
    setArchiving(agent);
    setArchivingRooms(null);
  }

  const archivingId = archiving?.id;
  useEffect(() => {
    if (archivingId === undefined) return;
    const controller = new AbortController();
    void fetchAgentRooms(client, archivingId, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.ok) setArchivingRooms({ ...result.value, agentId: archivingId });
    });
    return () => controller.abort();
  }, [client, archivingId]);

  async function archive(agent: AgentResponse) {
    setBusy(true);
    const message = settle(await archiveAgent(client, agent.id));
    setBusy(false);
    if (message === null) setArchiving(null);
    else setActionError(message);
  }

  async function restore(agent: AgentResponse) {
    setActionError(null);
    const result = await restoreAgent(client, agent.id);
    // Another agent took the name while this one was archived: ask for a new one.
    if (!result.ok && result.failure === "refused" && result.field === "name") setRenaming(agent);
    else {
      const message = settle(result);
      if (message !== null) setActionError(message);
    }
  }

  const listed = (catalog?.agents ?? []).filter(
    (agent) => agent.archived === (tab === "Archived") && matches(agent, query),
  );

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Agents"
          description="Find and manage agents in your workspace."
          action={
            catalog?.canCreate && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button>
                    New agent
                    <ChevronDown aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-90 max-w-[calc(100vw-(--spacing(8)))]">
                  <MenuItem
                    icon={Bot}
                    label="From scratch"
                    description="Configure the agent yourself."
                    onSelect={() => onNew(false)}
                  />
                  <MenuItem
                    icon={Sparkles}
                    label="With Metis"
                    description="Draft with Metis in the editor, then review."
                    onSelect={() => onNew(true)}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            )
          }
        />
        {banner}
        <LibraryFilters
          values={AGENT_TABS}
          value={tab}
          onChange={setTab}
          tabLabel="Agent catalogs"
          query={query}
          onQuery={setQuery}
          placeholder="Search agents…"
          searchLabel="Search agents"
        />
        {/* A failed archive says so in its confirmation, as Archive · Failed draws it. */}
        {actionError !== null && archiving === null && (
          <p role="alert" className="text-xs text-destructive">
            {actionError}
          </p>
        )}
        {catalog === null || loadError !== null ? (
          <LibraryListContent noun="agents" error={loadError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <AgentList
            agents={listed}
            tab={tab}
            query={query}
            noAgents={catalog.agents.length === 0}
            onClearSearch={() => setQuery("")}
            onOpen={onOpen}
            onEdit={onEdit}
            onArchive={confirmArchive}
            onRestore={(agent) => void restore(agent)}
          />
        )}
      </div>
      <ConfirmDialog
        open={archiving !== null}
        onClose={() => {
          setArchiving(null);
          setActionError(null);
        }}
        title={`Archive ${archiving?.name ?? ""}?`}
        description={archiveConsequence(archivingRooms?.agentId === archiving?.id ? archivingRooms : null)}
        confirmLabel="Archive"
        submittingLabel="Archiving…"
        submittingText={`Archiving ${archiving?.name ?? ""}…`}
        onConfirm={() => archiving && void archive(archiving)}
        submitting={busy}
        submitError={archiving === null ? null : actionError}
      />
      {renaming !== null && (
        <RestoreWithNameDialog
          agent={renaming}
          onClose={() => setRenaming(null)}
          onRestore={async (name) => {
            const result = await restoreAgent(client, renaming.id, name);
            if (!result.ok && result.failure === "refused") return result.message;
            return settle(result);
          }}
        />
      )}
    </div>
  );
}

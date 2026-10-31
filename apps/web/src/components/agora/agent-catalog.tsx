import type {
  AgentBody,
  AgentResponse,
  AgentRoomsResponse,
  AgentToolChoiceListResponse,
  ModelListResponse,
} from "@agora/contracts";
import { Plus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type AgentRefusal,
  type ApiClient,
  type ApiFailure,
  archiveAgent,
  createAgent,
  editAgent,
  fetchAgentRooms,
  fetchAgents,
  fetchAgentToolChoices,
  fetchModels,
  restoreAgent,
} from "@/lib/api.ts";
import { AgentFormDialog, type AgentSaveRefusal } from "./agent-form-dialog.tsx";
import { AGENT_TABS, AgentList, type AgentTab } from "./agent-list.tsx";
import { AgentProfile } from "./agent-profile.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LoadError } from "./load-error.tsx";
import { RestoreWithNameDialog } from "./restore-name-dialog.tsx";

type Props = {
  client: ApiClient;
  /** The workspace's name, which the editor's Tools section names when it has none (#390). */
  workspaceName?: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** #647: the address is New agent, whose editor opens once the catalog says the person may create agents. */
  creating?: boolean;
  /** #647: Library → Tools, for who may open it (an Owner); the editor's empty Tools section links to it. */
  onOpenTools?: () => void;
  /** Leaves the address of New agent: its editor closed, or the person may not create agents. */
  onCreatingClosed?: () => void;
  /** #648: the address is the editor of this agent, which opens once the catalog says the person may edit it. */
  editing?: string;
  /** Leaves the address of the agent's editor: it closed, or the person may not edit that agent. */
  onEditingClosed?: () => void;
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

/**
 * Library → Agents (#16), as the Library list of agora-design-system#8 draws it (#423, #424): the agents of the
 * workspace in two filters, Workspace and Archived, with search by name and description, and each agent's profile in a
 * Sheet. Anyone in the workspace sees it;
 * "New agent", "Edit", "Archive" and "Restore" show only to who may use them, and the API decides again.
 */
export function AgentCatalog({
  client,
  workspaceName,
  failureText,
  onSignedOut,
  banner,
  creating = false,
  onCreatingClosed,
  onOpenTools,
  editing,
  onEditingClosed,
}: Props) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<AgentTab>("Workspace");
  const [query, setQuery] = useState("");
  /** The form: `null` closed, "new" creating, an agent editing it. */
  const [form, setForm] = useState<"new" | AgentResponse | null>(null);
  const [profile, setProfile] = useState<AgentResponse | null>(null);
  const [archiving, setArchiving] = useState<AgentResponse | null>(null);
  /** The Rooms of the agent being archived, once read (#17); `null` while reading or when it failed. */
  const [archivingRooms, setArchivingRooms] = useState<(AgentRoomsResponse & { agentId: string }) | null>(null);
  const [renaming, setRenaming] = useState<AgentResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** #390: the workspace's Tools to pick, read each time the form opens; `undefined` while being read. */
  const [toolChoices, setToolChoices] = useState<AgentToolChoiceListResponse["tools"] | "failed" | undefined>();
  const formOpen = form !== null;
  const canCreate = catalog?.canCreate;
  useEffect(() => {
    if (!creating || canCreate === undefined) return;
    if (canCreate) setForm("new");
    else onCreatingClosed?.();
  }, [creating, canCreate, onCreatingClosed]);

  const editable = editing === undefined ? undefined : catalog?.agents.find((agent) => agent.id === editing);
  useEffect(() => {
    if (editing === undefined || catalog === null) return;
    // An archived agent is restored before it is edited, and one the person may not manage has no editor (#17).
    if (editable?.canManage && !editable.archived) setForm(editable);
    else onEditingClosed?.();
  }, [editing, catalog, editable, onEditingClosed]);

  function closeForm() {
    setForm(null);
    if (creating) onCreatingClosed?.();
    if (editing !== undefined) onEditingClosed?.();
  }
  const [models, setModels] = useState<ModelListResponse["models"]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const modelReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchModels(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setModels(result.value.models);
        setModelsError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setModelsError(failureText(result.failure));
    },
    formOpen,
  );

  useEffect(() => {
    const controller = new AbortController();
    if (!formOpen) return;
    let current = true;
    setToolChoices(undefined);
    void fetchAgentToolChoices(client, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) setToolChoices(result.value.tools);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setToolChoices("failed");
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, formOpen, onSignedOut]);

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

  async function save(body: AgentBody): Promise<AgentSaveRefusal | null> {
    const result =
      form === null || form === "new" ? await createAgent(client, body) : await editAgent(client, form.id, body);
    if (!result.ok && result.failure === "refused") return { field: result.field, message: result.message };
    const message = settle(result);
    return message === null ? null : { field: null, message };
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
              <Button onClick={() => setForm("new")}>
                <Plus aria-hidden />
                New agent
              </Button>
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
            onOpen={setProfile}
            onEdit={setForm}
            onArchive={confirmArchive}
            onRestore={(agent) => void restore(agent)}
          />
        )}
      </div>
      {form !== null && (
        <AgentFormDialog
          agent={form === "new" ? null : form}
          models={models}
          modelNotice={
            modelsError !== null && (
              <LoadError message={modelsError} pending={modelReading.pending} onRetry={modelReading.retry} />
            )
          }
          tools={toolChoices}
          workspaceName={workspaceName}
          onOpenTools={onOpenTools}
          onClose={closeForm}
          onSave={save}
        />
      )}
      <AgentProfile
        agent={profile}
        onClose={() => setProfile(null)}
        onEdit={(agent) => {
          setProfile(null);
          setForm(agent);
        }}
        onArchive={(agent) => {
          setProfile(null);
          confirmArchive(agent);
        }}
        onRestore={(agent) => {
          setProfile(null);
          void restore(agent);
        }}
      />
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

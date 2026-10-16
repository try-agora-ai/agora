import { type AgentBody, AgentName, type AgentResponse, type ModelListResponse } from "@agora/contracts";
import { Bot, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type AgentRefusal,
  type ApiClient,
  type ApiFailure,
  archiveAgent,
  createAgent,
  editAgent,
  fetchAgents,
  fetchModels,
  restoreAgent,
} from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { AgentCard } from "./agent-card.tsx";
import { AgentFormDialog, type AgentSaveRefusal } from "./agent-form-dialog.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { PersonAvatar } from "./person-avatar.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { WorkHeader } from "./work-header.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

type Tab = "workspace" | "archived";

type Catalog = { agents: AgentResponse[]; canCreate: boolean; models: ModelListResponse["models"] };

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

/**
 * Library → Agents (#16): the agents of the workspace in two tabs, Workspace and Archived, with search by name and
 * description. Anyone in the workspace sees it; "New agent", "Edit", "Archive" and "Restore" show only to who may use
 * them, and the API decides again. No screen was designed for it yet (founder's decision of 2026-10-15): it is built
 * from the library's components, and the design is pending.
 */
export function AgentCatalog({ client, failureText, onSignedOut }: Props) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("workspace");
  const [query, setQuery] = useState("");
  /** The form: `null` closed, "new" creating, an agent editing it. */
  const [form, setForm] = useState<"new" | AgentResponse | null>(null);
  const [card, setCard] = useState<AgentResponse | null>(null);
  const [archiving, setArchiving] = useState<AgentResponse | null>(null);
  const [renaming, setRenaming] = useState<AgentResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void Promise.all([fetchAgents(client), fetchModels(client)]).then(([agents, models]) => {
      if (!current) return;
      if (agents.ok && models.ok) {
        setCatalog({ agents: agents.value.agents, canCreate: agents.value.canCreate, models: models.value.models });
        return;
      }
      const failure = agents.ok ? (models.ok ? null : models.failure) : agents.failure;
      if (failure === "unauthenticated") onSignedOut();
      else if (failure !== null) setLoadError(failureText(failure));
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut]);

  /** Puts the agent the API answered in the list, in place of the one with its id. */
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
    (agent) => agent.archived === (tab === "archived") && matches(agent, query),
  );

  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <WorkHeader title="Agents">
        {catalog?.canCreate && <Button onClick={() => setForm("new")}>New agent</Button>}
      </WorkHeader>
      {loadError !== null && <p role="alert">{loadError}</p>}
      {catalog === null && loadError === null && <Skeleton className="h-13" />}
      {catalog !== null && (
        <>
          <div className="flex items-center gap-3">
            <Tabs value={tab} onValueChange={(value) => setTab(value === "archived" ? "archived" : "workspace")}>
              <TabsList>
                <TabsTrigger value="workspace">Workspace</TabsTrigger>
                <TabsTrigger value="archived">Archived</TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="relative ml-auto w-64">
              <Search aria-hidden className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Search agents"
                placeholder="Search agents"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="pl-8"
              />
            </div>
          </div>
          {actionError !== null && (
            <p role="alert" className="text-xs text-destructive">
              {actionError}
            </p>
          )}
          {listed.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
              <WorkEmptyState
                icon={Bot}
                title={
                  query.trim() !== ""
                    ? "No matching agents"
                    : tab === "archived"
                      ? "No archived agents"
                      : "No agents yet"
                }
                description={
                  query.trim() !== ""
                    ? "Try another name or description."
                    : tab === "archived"
                      ? "Archived agents show here, and can be restored."
                      : "Agents work with people in Rooms when someone mentions them."
                }
              />
            </div>
          ) : (
            <ul
              aria-label={tab === "archived" ? "Archived agents" : "Workspace agents"}
              className="flex min-h-0 flex-col gap-1 overflow-y-auto"
            >
              {listed.map((agent) => (
                <li
                  key={agent.id}
                  aria-label={agent.name}
                  className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-accent"
                >
                  <button
                    type="button"
                    aria-label={`Open ${agent.name}`}
                    onClick={() => setCard(agent)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <PersonAvatar name={agent.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm leading-[21px] font-medium">{agent.name}</span>
                        <AgentBadge />
                      </span>
                      <span className={cn("truncate text-xs leading-[18px] text-muted-foreground")}>
                        {agent.description}
                      </span>
                    </span>
                  </button>
                  {agent.canManage && !agent.archived && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => setForm(agent)}>
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setActionError(null);
                          setArchiving(agent);
                        }}
                      >
                        Archive
                      </Button>
                    </>
                  )}
                  {agent.canManage && agent.archived && (
                    <Button variant="ghost" size="sm" onClick={() => void restore(agent)}>
                      Restore
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {form !== null && (
            <AgentFormDialog
              agent={form === "new" ? null : form}
              models={catalog.models}
              onClose={() => setForm(null)}
              onSave={save}
            />
          )}
        </>
      )}
      <AgentCard agent={card} onClose={() => setCard(null)} />
      <ConfirmDialog
        open={archiving !== null}
        onClose={() => setArchiving(null)}
        title={`Archive ${archiving?.name ?? ""}?`}
        // The Rooms it is in are listed here once agents can be added to Rooms (#17).
        description="It stops answering mentions in the Rooms it is in. It stays in those Rooms, marked Archived, and restoring it brings it back in the same Rooms."
        confirmLabel="Archive"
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

/** Asks for a new name when another agent took this one's while it was archived. */
function RestoreWithNameDialog({
  agent,
  onClose,
  onRestore,
}: {
  agent: AgentResponse;
  onClose: () => void;
  onRestore: (name: string) => Promise<string | null>;
}) {
  const [name, setName] = useState(agent.name);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    const checked = AgentName.safeParse(name);
    if (!checked.success) {
      setRefusal(checked.error.issues[0]?.message ?? "Check the name.");
      return;
    }
    setSubmitting(true);
    const failure = await onRestore(checked.data);
    setSubmitting(false);
    if (failure === null) onClose();
    else setRefusal(failure);
  }

  return (
    <FormDialog
      open
      onClose={onClose}
      title="Choose a new name"
      description={`Another agent took the name "${agent.name}" while this one was archived.`}
      submitLabel="Restore"
      submittingText="Restoring…"
      onSubmit={submit}
      submitting={submitting}
      dirty={name !== agent.name}
      submitError={null}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="restore-name" className="text-[13px] leading-5 font-normal">
          Name
        </FieldLabel>
        <Input
          id="restore-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setRefusal(null);
          }}
          aria-invalid={refusal !== null}
          aria-describedby="restore-name-hint"
          readOnly={submitting}
          autoComplete="off"
          className="h-auto px-3 py-2 text-sm leading-[21px] aria-invalid:ring-0 md:text-sm"
        />
        <FieldDescription
          id="restore-name-hint"
          role={refusal === null ? undefined : "alert"}
          className={cn("text-xs leading-[18px]", refusal !== null && "text-destructive")}
        >
          {refusal ?? "People will mention this agent with @name."}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}

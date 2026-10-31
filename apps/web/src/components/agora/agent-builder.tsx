import {
  AgentBody,
  type AgentResponse,
  type AgentRoomsResponse,
  type AgentSkillChoiceListResponse,
  type AgentToolChoiceListResponse,
  type ModelListResponse,
} from "@agora/contracts";
import { Bot, ChevronDown, ChevronLeft, MessageSquare, Wrench } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  createAgent,
  editAgent,
  fetchAgentRooms,
  fetchAgentSkillChoices,
  fetchAgents,
  fetchAgentToolChoices,
  fetchModels,
} from "@/lib/api.ts";
import { AGENTS_PATH, editAgentPath, TOOLS_PATH } from "@/lib/route.ts";
import { markOf } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import {
  type ConfigurationChange,
  ConfigurationChanges,
  selectionChange,
  textChange,
} from "./configuration-changes.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { SkillPicker } from "./skill-picker.tsx";
import { ToolOption } from "./tool-option.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Common = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The workspace's name, which the Tools section names when it has none. */
  workspaceName: string;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** Holds a move inside Work while there are unsaved changes; `null` lets every move through. */
  guardLeave: (guard: ((next: string) => boolean) | null) => void;
  /** #649: opens a Room to try the saved agent in; resolves with what to show when it could not. */
  onTry: (agent: { id: string; name: string }) => Promise<string | null>;
  /** #647: the empty Tools section links to Library → Tools only for who may open it (an Owner). */
  canOpenTools: boolean;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Props = Common & {
  /** `null` creates an agent; an id edits that agent. */
  agentId: string | null;
};

// The text fields; the Tools (#390) and the Skills (#645) are picked in their own sections.
type AgentField = Exclude<keyof AgentBody, "toolIds" | "skillIds">;
type Draft = Record<AgentField, string>;

const FIELDS: readonly AgentField[] = ["name", "description", "instructions", "model"];

const draftOf = (agent: AgentResponse | null): Draft =>
  agent === null
    ? { name: "", description: "", instructions: "", model: "" }
    : { name: agent.name, description: agent.description, instructions: agent.instructions, model: agent.model.id };

// The limit of the contract, so the hint and the API never disagree.
const DESCRIPTION_MAX = AgentBody.shape.description.maxLength ?? 160;

const FIELD_CLASS = "h-auto px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * #431: New agent and Edit, a page of their own as the builder of the Dust draws it (ADR-0079, captures 06 and 07 of
 * the journeys, agent-builder.tsx of the prototype): the form on the left, the agent's summary on the right, Cancel and
 * Save at the foot. The agent is read from the catalog, which says who may create and manage it; anyone else reads
 * Agent not found, as the API would answer them.
 */
export function AgentBuilder({ agentId, ...common }: Props) {
  const { client, failureText, onSignedOut, go } = common;
  const [opened, setOpened] = useState<{ agent: AgentResponse | null } | "not-found" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgents(client, signal), [client]),
    (result) => {
      if (!result.ok) {
        if (result.failure === "unauthenticated") onSignedOut();
        else setLoadError(failureText(result.failure));
        return;
      }
      setLoadError(null);
      const agent = result.value.agents.find((listed) => listed.id === agentId && listed.canManage);
      if (agentId === null) setOpened(result.value.canCreate ? { agent: null } : "not-found");
      else setOpened(agent === undefined ? "not-found" : { agent });
    },
  );

  if (opened === null || opened === "not-found") {
    return (
      <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
        {common.banner}
        {loadError !== null ? (
          <LoadError message={loadError} pending={reading.pending} onRetry={reading.retry} className="m-7" />
        ) : opened === null ? (
          <Skeleton className="m-7 h-13" />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <WorkEmptyState
              icon={Bot}
              title="Agent not found"
              description="This agent doesn't exist, or you can't edit it."
            >
              <Button variant="outline" onClick={() => go(AGENTS_PATH)}>
                Back to agents
              </Button>
            </WorkEmptyState>
          </div>
        )}
      </div>
    );
  }
  return <BuilderForm {...common} agent={opened.agent} />;
}

function BuilderForm({
  agent,
  client,
  failureText,
  onSignedOut,
  workspaceName,
  go,
  guardLeave,
  canOpenTools,
  banner,
  onTry,
}: Common & { agent: AgentResponse | null }) {
  const initial = draftOf(agent);
  const initialTools = agent?.tools.map((tool) => tool.id) ?? [];
  const [draft, setDraft] = useState<Draft>(initial);
  const [toolIds, setToolIds] = useState<string[]>(initialTools);
  const initialSkills = agent?.skills.map((skill) => skill.id) ?? [];
  const [skillIds, setSkillIds] = useState<string[]>(initialSkills);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  /** #645: the workspace's active Skills to pick; `undefined` while being read. */
  const [skills, setSkills] = useState<AgentSkillChoiceListResponse["skills"] | "failed" | undefined>();
  const [errors, setErrors] = useState<Partial<Record<AgentField, string>>>({});
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [models, setModels] = useState<ModelListResponse["models"]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  /** #390: the workspace's Tools to pick; `undefined` while being read. */
  const [tools, setTools] = useState<AgentToolChoiceListResponse["tools"] | "failed" | undefined>();
  /** The body Review changes would save, while it is open. */
  const [reviewing, setReviewing] = useState<AgentBody | null>(null);
  /** The Rooms the agent is in, for Who is affected; `"failed"` when not read. */
  const [rooms, setRooms] = useState<AgentRoomsResponse | "failed" | null>(null);
  /** Where the person was going when Discard changes? asked. */
  const [leavingTo, setLeavingTo] = useState<string | null>(null);

  const toolsChanged =
    toolIds.length !== initialTools.length || toolIds.some((toolId) => !initialTools.includes(toolId));
  // Trimmed, as the API keeps them and as What changed compares them: a space at the end is not a new version.
  const skillsChanged =
    skillIds.length !== initialSkills.length || skillIds.some((skillId) => !initialSkills.includes(skillId));
  const dirty = FIELDS.some((key) => draft[key].trim() !== initial[key].trim()) || toolsChanged || skillsChanged;

  const modelReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchModels(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setModels(result.value.models);
        setModelsError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setModelsError(failureText(result.failure));
    },
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchAgentToolChoices(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setTools(result.value.tools);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setTools("failed");
    });
    void fetchAgentSkillChoices(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setSkills(result.value.skills);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setSkills("failed");
    });
    return () => controller.abort();
  }, [client, onSignedOut]);

  // Who is affected: read when the review opens, so it names the Rooms as they are when the person saves.
  const agentId = agent?.id;
  const reviewOpen = reviewing !== null;
  useEffect(() => {
    if (!reviewOpen || agentId === undefined) return;
    const controller = new AbortController();
    setRooms(null);
    void fetchAgentRooms(client, agentId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setRooms(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRooms("failed");
    });
    return () => controller.abort();
  }, [client, agentId, reviewOpen, onSignedOut]);

  // A page opened from a button: the focus goes to its title, so the keyboard and a screen reader start there.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);

  // A move inside Work with unsaved changes waits for Discard changes?; closing the tab asks the browser's question.
  useEffect(() => {
    if (!dirty) return;
    guardLeave((next) => {
      setLeavingTo(next);
      return false;
    });
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => {
      guardLeave(null);
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty, guardLeave]);

  function leave(next: string) {
    guardLeave(null);
    go(next);
  }

  // #646: a model the environment no longer offers stays shown on the agent that uses it, not choosable: the API
  // refuses to save it, so the page says so and asks for another. Before the models are read, none is unavailable.
  const unavailable =
    agent !== null && models.length > 0 && !models.some((model) => model.id === agent.model.id) ? agent.model : null;
  const unavailableText = `${unavailable?.name} isn't available in this workspace anymore. Choose another model.`;
  const keepsUnavailable = unavailable !== null && draft.model === unavailable.id;
  const modelName = (id: string) =>
    models.find((model) => model.id === id)?.name ?? (id === agent?.model.id ? agent.model.name : id);
  const toolName = (id: string) =>
    (Array.isArray(tools) ? tools.find((tool) => tool.id === id)?.name : undefined) ??
    agent?.tools.find((tool) => tool.id === id)?.name ??
    id;
  const skillName = (id: string) =>
    (Array.isArray(skills) ? skills.find((skill) => skill.id === id)?.name : undefined) ??
    agent?.skills.find((skill) => skill.id === id)?.name ??
    id;

  function change(key: AgentField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function toggleTool(toolId: string) {
    setToolIds((current) =>
      current.includes(toolId) ? current.filter((other) => other !== toolId) : [...current, toolId],
    );
    setToolsError(null);
  }

  function toggleSkill(skillId: string) {
    setSkillIds((current) =>
      current.includes(skillId) ? current.filter((other) => other !== skillId) : [...current, skillId],
    );
    setSkillsError(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (keepsUnavailable) {
      setErrors({ model: unavailableText });
      return;
    }
    // The same rules the API applies, so a refused field never leaves the page. The Tools go only when they changed:
    // left out, the API keeps the agent's (#384).
    // #645: the Skills likewise.
    const checked = AgentBody.safeParse({
      ...draft,
      ...(toolsChanged && { toolIds }),
      ...(skillsChanged && { skillIds }),
    });
    if (!checked.success) {
      const found: Partial<Record<AgentField, string>> = {};
      let toolsIssue: string | null = null;
      let skillsIssue: string | null = null;
      for (const issue of checked.error.issues) {
        const key = FIELDS.find((field) => field === issue.path[0]);
        if (key !== undefined) found[key] ??= issue.message;
        else if (issue.path[0] === "toolIds") toolsIssue ??= issue.message;
        else if (issue.path[0] === "skillIds") skillsIssue ??= issue.message;
      }
      setErrors(found);
      setToolsError(toolsIssue);
      setSkillsError(skillsIssue);
      return;
    }
    // #431: an agent that exists is saved from Review changes; a new one has nothing to compare and is created at once.
    if (agent === null) void save(checked.data);
    else setReviewing(checked.data);
  }

  async function save(body: AgentBody) {
    setSubmitting(true);
    setSubmitError(null);
    const result = agent === null ? await createAgent(client, body) : await editAgent(client, agent.id, body);
    setSubmitting(false);
    if (result.ok) {
      // #649: a new agent stays in its editor, now saved, where Try it in a Room is offered; an edit goes back to the list.
      leave(agent === null ? editAgentPath(result.value.id) : AGENTS_PATH);
      return;
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    const message = result.failure === "refused" ? result.message : failureText(result.failure);
    const field = result.failure === "refused" ? result.field : null;
    // A refusal on a field goes back to it, in the editor; one about the whole agent stays where Save was pressed.
    if (field !== null) setReviewing(null);
    if (field === null) setSubmitError(message);
    else if (field === "toolIds") setToolsError(message);
    else if (field === "skillIds") setSkillsError(message);
    else setErrors({ [field]: message });
  }

  const changes: ConfigurationChange[] =
    agent === null
      ? []
      : [
          ...textChange("Name", initial.name, draft.name),
          ...textChange("Description", initial.description, draft.description),
          ...textChange("Instructions", initial.instructions, draft.instructions, true),
          ...(draft.model === initial.model
            ? []
            : [{ label: "Model", detail: `${modelName(initial.model)} → ${modelName(draft.model)}` }]),
          ...selectionChange("Tools", initialTools, toolIds, toolName),
          ...selectionChange("Skills", initialSkills, skillIds, skillName),
        ];

  const hint = (key: AgentField, text: string, warning = false) => (
    <FieldDescription
      id={`agent-${key}-hint`}
      role={errors[key] === undefined ? undefined : "alert"}
      className={cn("text-xs leading-normal", (warning || errors[key] !== undefined) && "text-destructive")}
    >
      {errors[key] ?? text}
    </FieldDescription>
  );
  const label = (key: AgentField, text: string) => (
    <FieldLabel htmlFor={`agent-${key}`} className="text-13 leading-5 font-medium">
      {text}
    </FieldLabel>
  );
  const common = (key: AgentField) => ({
    id: `agent-${key}`,
    value: draft[key],
    "aria-invalid": errors[key] !== undefined,
    "aria-describedby": `agent-${key}-hint`,
  });
  const title = agent === null ? "New agent" : `Edit ${agent.name}`;
  const section = "flex flex-col gap-3";
  const heading = "text-sm leading-normal font-semibold";

  return (
    <div className="flex h-svh flex-col">
      <header className="flex items-center gap-2 border-b border-border px-5 py-3">
        <Button variant="ghost" size="icon" aria-label="Back to agents" onClick={() => go(AGENTS_PATH)}>
          <ChevronLeft aria-hidden />
        </Button>
        <h1
          ref={titleRef}
          id="agent-builder-title"
          tabIndex={-1}
          className="text-base leading-6 font-semibold outline-none"
        >
          {title}
        </h1>
        {dirty && <span className="text-xs leading-normal text-muted-foreground">Unsaved changes</span>}
      </header>
      {banner && <div className="px-7 pt-4">{banner}</div>}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_22rem]">
        <form
          aria-labelledby="agent-builder-title"
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-col border-r border-border"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">
            <div className="mx-auto flex max-w-170 flex-col gap-8">
              <section className={section}>
                <h2 className={heading}>Behavior</h2>
                <Field className="gap-2">
                  {label("instructions", "Instructions")}
                  <Textarea
                    {...common("instructions")}
                    readOnly={submitting}
                    onChange={(event) => change("instructions", event.target.value)}
                    placeholder="How the agent should work and answer"
                    rows={10}
                    className={cn(FIELD_CLASS, "min-h-56")}
                  />
                  {hint("instructions", "The agent follows these in every Room it is in.")}
                </Field>
                <Field className="gap-2">
                  {label("model", "Model")}
                  {/* Native, drawn as Controls / Select (design/178-agents-library): the library has no select primitive yet. */}
                  <div className="relative">
                    <select
                      {...common("model")}
                      disabled={submitting}
                      onChange={(event) => change("model", event.target.value)}
                      className={cn(
                        "h-10 w-full appearance-none rounded-lg border border-input bg-transparent pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive",
                        draft.model === "" && "text-muted-foreground",
                      )}
                    >
                      <option value="" disabled>
                        Choose a model
                      </option>
                      {unavailable && (
                        <option value={unavailable.id} disabled>
                          {`${unavailable.name} (unavailable)`}
                        </option>
                      )}
                      {models.map((model) => (
                        <option key={model.id} value={model.id} className="text-foreground">
                          {model.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute top-3 right-3 size-4 text-muted-foreground"
                    />
                  </div>
                  {keepsUnavailable
                    ? hint("model", unavailableText, true)
                    : hint("model", "The model that writes the agent's answers.")}
                  {modelsError !== null && (
                    <LoadError message={modelsError} pending={modelReading.pending} onRetry={modelReading.retry} />
                  )}
                </Field>
              </section>
              <fieldset aria-labelledby="agent-tools-label" className={section}>
                {/* The group is named by "Tools" alone; the count beside it is read as its own text. */}
                <legend className="flex w-full items-baseline justify-between gap-2">
                  <span id="agent-tools-label" className={heading}>
                    Tools
                  </span>
                  {Array.isArray(tools) && tools.length > 0 && (
                    <span className="text-xs leading-normal text-muted-foreground">{`${toolIds.length} selected`}</span>
                  )}
                </legend>
                <p className="text-xs leading-normal text-muted-foreground">
                  What this agent may use. Picking a tool doesn't put it in every Room: a Room allows it only when its
                  audience is the workspace or one of the Room's Collections.
                </p>
                {tools === undefined && <Skeleton className="h-14" />}
                {tools === "failed" && (
                  <p role="alert" className="text-xs leading-normal text-destructive">
                    Couldn't read the Tools of the workspace. Open the editor again; the agent keeps the ones it has.
                  </p>
                )}
                {Array.isArray(tools) && tools.length === 0 && (
                  <div className="flex flex-col items-center gap-3 rounded-lg border border-border px-4 py-5 text-center">
                    <Wrench aria-hidden className="size-5 text-muted-foreground" />
                    <p className="text-13 leading-5 text-muted-foreground">
                      {`No tools in ${workspaceName} yet. `}
                      {canOpenTools ? (
                        <>
                          Add one in{" "}
                          <a
                            href={TOOLS_PATH}
                            className="font-medium text-foreground underline underline-offset-4"
                            onClick={(event) => {
                              event.preventDefault();
                              go(TOOLS_PATH);
                            }}
                          >
                            Library → Tools
                          </a>
                          , then pick it here.
                        </>
                      ) : (
                        "An Owner adds them in Library → Tools, then you pick them here."
                      )}
                    </p>
                  </div>
                )}
                {Array.isArray(tools) && tools.length > 0 && (
                  <ul aria-label="Tools of the workspace" className="flex flex-col rounded-lg border border-border p-1">
                    {tools.map((tool) => (
                      <ToolOption
                        key={tool.id}
                        provider={markOf(tool.serverUrl)}
                        name={tool.name}
                        meta={`Audience: ${tool.audience?.name ?? "Workspace"}`}
                        checked={toolIds.includes(tool.id)}
                        onToggle={() => toggleTool(tool.id)}
                        disabled={submitting}
                      />
                    ))}
                  </ul>
                )}
                {toolsError !== null && (
                  <p role="alert" className="text-xs leading-normal text-destructive">
                    {toolsError}
                  </p>
                )}
              </fieldset>
              <SkillPicker
                skills={skills}
                current={agent?.skills ?? []}
                selected={skillIds}
                onToggle={toggleSkill}
                disabled={submitting}
                error={skillsError}
                canOpenSkills={canOpenTools}
                go={go}
              />
              <section className={section}>
                <h2 className={heading}>Details</h2>
                <Field className="gap-2">
                  {label("name", "Name")}
                  <Input
                    {...common("name")}
                    readOnly={submitting}
                    onChange={(event) => change("name", event.target.value)}
                    placeholder="e.g. Atlas"
                    autoComplete="off"
                    className={FIELD_CLASS}
                  />
                  {hint(
                    "name",
                    agent === null
                      ? "People will mention this agent with @name."
                      : "Renaming updates how this agent appears in past messages.",
                  )}
                </Field>
                <Field className="gap-2">
                  {label("description", "Description")}
                  <Input
                    {...common("description")}
                    readOnly={submitting}
                    onChange={(event) => change("description", event.target.value)}
                    placeholder="What it is for"
                    autoComplete="off"
                    className={FIELD_CLASS}
                  />
                  {hint("description", `Up to ${DESCRIPTION_MAX} characters.`)}
                </Field>
              </section>
            </div>
          </div>
          <footer className="flex items-center justify-between gap-3 border-t border-border px-7 py-3">
            <Button type="button" variant="outline" onClick={() => go(AGENTS_PATH)} disabled={submitting}>
              Cancel
            </Button>
            <div className="flex items-center gap-3">
              {submitError !== null && reviewing === null && <Notice>{submitError}</Notice>}
              {/* An agent that exists has nothing to review until something changed. */}
              <Button type="submit" disabled={submitting || (agent !== null && !dirty)}>
                {submitting && reviewing === null && <Spinner aria-hidden="true" />}
                Save
              </Button>
            </div>
          </footer>
        </form>
        <AgentSummary
          name={draft.name}
          description={draft.description}
          model={draft.model === "" ? null : modelName(draft.model)}
          tools={toolIds.length}
          saved={agent && { id: agent.id, name: agent.name }}
          onTry={onTry}
        />
      </div>
      <FormDialog
        open={reviewing !== null}
        onClose={() => setReviewing(null)}
        title="Review changes"
        description={`Saving creates version ${(agent?.version ?? 0) + 1} of ${draft.name.trim()}.`}
        submitLabel="Save"
        submittingText="Saving…"
        onSubmit={() => reviewing && void save(reviewing)}
        submitting={submitting}
        dirty={false}
        submitError={submitError}
        size="medium"
      >
        <div className="flex flex-col gap-5">
          <ConfigurationChanges changes={changes} />
          <WhoIsAffected rooms={rooms} />
        </div>
      </FormDialog>
      <ConfirmDialog
        open={leavingTo !== null}
        onClose={() => setLeavingTo(null)}
        title="Discard changes?"
        description="What you changed in this agent will be lost."
        confirmLabel="Discard"
        // Discarding is immediate: it never shows as on its way.
        submittingLabel="Discarding…"
        submittingText="Discarding the changes…"
        onConfirm={() => leavingTo !== null && leave(leavingTo)}
        submitting={false}
        submitError={null}
      />
    </div>
  );
}

/**
 * "Who is affected" of Review changes: the Rooms the agent is in that the person is a member of, by name, and only a
 * count of the others (#17), whose names the API never sends to them.
 */
function WhoIsAffected({ rooms }: { rooms: AgentRoomsResponse | "failed" | null }) {
  const read = rooms !== null && rooms !== "failed" ? rooms : null;
  const others = read?.otherRooms ?? 0;
  return (
    <section aria-labelledby="who-is-affected-label" className="flex flex-col gap-2">
      <h3 id="who-is-affected-label" className="text-13 leading-5 font-medium">
        Who is affected
      </h3>
      <p className="text-13 leading-5 text-muted-foreground">
        New requests use the new version. Answers already started keep the version they began with.
      </p>
      {rooms === null && <Skeleton className="h-10" />}
      {rooms === "failed" && (
        <p className="text-13 leading-5 text-muted-foreground">Couldn't read the Rooms of this agent.</p>
      )}
      {read !== null && read.rooms.length === 0 && others === 0 && (
        <p className="text-13 leading-5">No Room includes this agent yet.</p>
      )}
      {read !== null && read.rooms.length > 0 && (
        <ul aria-label="Rooms with this agent" className="flex flex-col gap-1">
          {read.rooms.map((room) => (
            <li key={room.id} className="text-13 leading-5 font-medium">
              {room.name}
            </li>
          ))}
        </ul>
      )}
      {others > 0 && (
        <p className="text-13 leading-5">
          {`${read !== null && read.rooms.length > 0 ? "And" : "In"} ${others} other ${others === 1 ? "Room" : "Rooms"} you're not in.`}
        </p>
      )}
    </section>
  );
}

/** The right side of the editor, as Agent profile of the prototype: the agent as people will see it, as it is typed. */
function AgentSummary({
  name,
  description,
  model,
  tools,
  saved,
  onTry,
}: {
  name: string;
  description: string;
  model: string | null;
  tools: number;
  /** The agent as saved: only a saved agent can be tried. */
  saved: { id: string; name: string } | null;
  onTry: (agent: { id: string; name: string }) => Promise<string | null>;
}) {
  const shown = name.trim();
  const [trying, setTrying] = useState(false);
  const [tryError, setTryError] = useState<string | null>(null);

  async function tryIt(agent: { id: string; name: string }) {
    setTrying(true);
    setTryError(null);
    const message = await onTry(agent);
    // A Room that opened takes the person away from this page; only a failure comes back here.
    if (message !== null) {
      setTrying(false);
      setTryError(message);
    }
  }
  return (
    <aside aria-label="Agent summary" className="flex flex-col gap-4 overflow-y-auto bg-muted/40 px-6 py-8">
      <div className="flex flex-col items-center gap-2 text-center">
        {shown === "" ? (
          <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Bot aria-hidden className="size-4" />
          </span>
        ) : (
          <Avatar kind="agent" name={shown} />
        )}
        <h2 className="text-base leading-6 font-semibold break-words">{shown === "" ? "Your agent" : shown}</h2>
        <span className="text-xs leading-normal text-muted-foreground">Workspace agent</span>
      </div>
      <p className="text-13 leading-5 break-words text-muted-foreground">
        {description.trim() === "" ? "Your description will appear here." : description.trim()}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-13 leading-5">
        <dt className="text-muted-foreground">Model</dt>
        <dd>{model ?? "Not chosen"}</dd>
        <dt className="text-muted-foreground">Tools</dt>
        <dd>{tools === 0 ? "None" : tools}</dd>
      </dl>
      <p className="text-xs leading-normal text-muted-foreground">
        In a Room, the agent answers when someone mentions it, and uses that Room's Collections.
      </p>
      {saved && (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <p className="text-13 leading-5">{`${saved.name} is ready. Try it with you alone in a Room.`}</p>
          <Button variant="outline" disabled={trying} onClick={() => void tryIt(saved)}>
            {trying ? <Spinner aria-hidden="true" /> : <MessageSquare aria-hidden />}
            Try it in a Room
          </Button>
          {tryError !== null && <Notice>{tryError}</Notice>}
        </div>
      )}
    </aside>
  );
}

import {
  type AgentAssistResponse,
  AgentBody,
  type AgentResponse,
  type AgentRoomsResponse,
  type AgentSkillChoiceListResponse,
  type AgentToolChoiceListResponse,
  type CollectionListResponse,
  type DataSourceListResponse,
  type ModelListResponse,
  type ReasoningLevel,
} from "@agora/contracts";
import { Bot, ChevronDown, MessageSquare } from "lucide-react";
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
  assistAgent,
  createAgent,
  editAgent,
  fetchAgentRooms,
  fetchAgentSkillChoices,
  fetchAgents,
  fetchAgentToolChoices,
  fetchCollections,
  fetchDataSources,
  fetchModels,
} from "@/lib/api.ts";
import { modelGroups } from "@/lib/model-providers.ts";
import { AGENTS_PATH, editAgentPath } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { AgentKnowledgeImpact } from "./agent-knowledge-impact.tsx";
import { AgentTalkAudience } from "./agent-talk-audience.tsx";
import { Avatar } from "./avatar.tsx";
import { type Capabilities, CapabilitiesBlock } from "./capabilities-block.tsx";
import {
  type ConfigurationChange,
  ConfigurationChanges,
  selectionChange,
  textChange,
} from "./configuration-changes.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { EditorLayout, EditorSurface } from "./editor-surface.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { MetisTab, type SuggestionView, useMetisConversation } from "./metis-tab.tsx";
import { Notice } from "./notice.tsx";
import { ToolAccessLevels } from "./tool-access-levels.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Common = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The workspace's name, which Add capabilities names when it has no Tools nor Skills. */
  workspaceName: string;
  /** Opens another address of Work. */
  go: (path: string) => void;
  /** Holds a move inside Work while there are unsaved changes; `null` lets every move through. */
  guardLeave: (guard: ((next: string) => boolean) | null) => void;
  /** #649: opens a Room to try the saved agent in; resolves with what to show when it could not. */
  onTry: (agent: { id: string; name: string }) => Promise<string | null>;
  /** #741: the agent was saved, so what lists the agents under the editor reads them again. */
  onSaved: () => void;
  /** #647: Add capabilities, empty, links to Library → Tools and → Skills only for who may open them (an Owner). */
  canOpenTools: boolean;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Props = Common & {
  /** `null` creates an agent; an id edits that agent. */
  agentId: string | null;
  /** #763: a new agent opens on Metis (New agent ▾ With Metis), or on the form (From scratch). */
  withMetis: boolean;
};

type AgentSuggestion = AgentAssistResponse["suggestions"][number];

// The text fields; the Tools (#390), the Skills (#645) and the Collections (#756) are picked in Capabilities and
// knowledge (#740).
type AgentField = Exclude<keyof AgentBody, "toolIds" | "skillIds" | "collectionIds" | "reasoningLevel">;
type Draft = Record<AgentField, string>;

const FIELDS: readonly AgentField[] = ["name", "description", "instructions", "model"];

const draftOf = (agent: AgentResponse | null): Draft =>
  agent === null
    ? { name: "", description: "", instructions: "", model: "" }
    : { name: agent.name, description: agent.description, instructions: agent.instructions, model: agent.model.id };

/** #1302: the reasoning levels as the picker names them, in the contract's order. */
const REASONING_LEVELS: ReadonlyArray<{ value: ReasoningLevel; name: string }> = [
  { value: "off", name: "Off" },
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
];
const reasoningName = (level: ReasoningLevel) => REASONING_LEVELS.find((each) => each.value === level)?.name ?? level;

// The limit of the contract, so the hint and the API never disagree.
const DESCRIPTION_MAX = AgentBody.shape.description.maxLength ?? 160;

const FIELD_CLASS = "h-auto px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * #431: New agent and Edit, as the builder of the Dust draws it (ADR-0079, captures 06 and 07 of the journeys); #741, one
 * surface over the whole screen, with its own address: the form on the left, the side panel with the agent's Summary on
 * the right, Cancel and Review changes at the foot. The agent is read from the catalog, which says who may create and manage it; anyone else reads
 * Agent not found, as the API would answer them.
 */
export function AgentBuilder({ agentId, withMetis, ...common }: Props) {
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

  // The same surface while the agent is read and once it is: it keeps what opened it, to give it the focus back.
  return (
    <EditorSurface onClose={() => go(AGENTS_PATH)}>
      {opened === null || opened === "not-found" ? (
        <EditorLayout title={agentId === null ? "Create new agent" : "Edit agent"} banner={common.banner}>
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
        </EditorLayout>
      ) : (
        <BuilderForm {...common} agent={opened.agent} withMetis={withMetis} />
      )}
    </EditorSurface>
  );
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
  onSaved,
  withMetis,
}: Common & { agent: AgentResponse | null; withMetis: boolean }) {
  /** #950: the model a new agent starts with, the workspace's default once the models are read. */
  const [defaultModel, setDefaultModel] = useState("");
  const initial = agent === null ? { ...draftOf(null), model: defaultModel } : draftOf(agent);
  const initialTools = agent?.tools.map((tool) => tool.id) ?? [];
  const [draft, setDraft] = useState<Draft>(initial);
  // #1302: a new agent starts at the API's default, `low`.
  const initialReasoning = agent?.reasoningLevel ?? "low";
  const [reasoningLevel, setReasoningLevel] = useState<ReasoningLevel>(initialReasoning);
  const reasoningChanged = reasoningLevel !== initialReasoning;
  const [toolIds, setToolIds] = useState<string[]>(initialTools);
  const initialSkills = agent?.skills.map((skill) => skill.id) ?? [];
  const [skillIds, setSkillIds] = useState<string[]>(initialSkills);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  // #756 (ADR-0082): the Collections the agent knows, of the ones the person reads.
  // #1409 (ADR-0170): a new agent starts with the Company ticked, once the Collections are read; left as is, the API
  // gives it the Company, so nothing is sent for it and the form is not dirty.
  const [companyStart, setCompanyStart] = useState<string[]>([]);
  const initialCollections = agent?.collections.map((collection) => collection.id) ?? companyStart;
  const [collectionIds, setCollectionIds] = useState<string[]>(initialCollections);
  const startsWithCompany = useRef(agent === null).current;
  const [collectionsError, setCollectionsError] = useState<string | null>(null);
  /** The Collections the person reads, to pick; `undefined` while being read. */
  const [collections, setCollections] = useState<CollectionListResponse["collections"] | "failed" | undefined>();
  /** The name of each Collection a change may name: the agent's, then the ones the person reads once read. */
  const [collectionNames, setCollectionNames] = useState(
    () => new Map(agent?.collections.map((collection) => [collection.id, collection.name])),
  );
  // Of setters alone, so the reading of the Collections, in the effect below, can use it.
  const listCollections = useRef((listed: CollectionListResponse["collections"]) => {
    setCollections(listed);
    const company = listed.find((collection) => collection.isCompany === true);
    if (startsWithCompany && company !== undefined) {
      setCompanyStart([company.id]);
      // Only while nothing was picked yet: a choice made before the list came stays.
      setCollectionIds((now) => (now.length === 0 ? [company.id] : now));
    }
    setCollectionNames((now) => new Map([...now, ...listed.map((one) => [one.id, one.name] as const)]));
  }).current;
  /** Whether the person reads the data sources (an Owner), as when the editor opened. */
  const readsDataSources = useRef(canOpenTools);
  /** Where their content comes from, which only an Owner reads; `null` for anyone else, or until read. */
  const [dataSources, setDataSources] = useState<DataSourceListResponse["dataSources"] | null>(null);
  /** #645: the workspace's active Skills to pick; `undefined` while being read. */
  const [skills, setSkills] = useState<AgentSkillChoiceListResponse["skills"] | "failed" | undefined>();
  const [errors, setErrors] = useState<Partial<Record<AgentField, string>>>({});
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [models, setModels] = useState<ModelListResponse["models"]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState("");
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
  const collectionsChanged =
    collectionIds.length !== initialCollections.length ||
    collectionIds.some((collectionId) => !initialCollections.includes(collectionId));
  // The API keeps the fields trimmed, so the saved ones need no trimming.
  const dirty =
    FIELDS.some((key) => draft[key].trim() !== initial[key]) ||
    reasoningChanged ||
    toolsChanged ||
    skillsChanged ||
    collectionsChanged;
  // ADR-0082: who does not read every Collection the agent knows cannot save it.
  const locked = agent !== null && agent.hiddenCollectionCount > 0;

  const modelReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchModels(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setModels(result.value.models);
        setModelsError(null);
        // #950: a new agent starts with the default; an agent being edited, or a model already chosen, keeps its own.
        const chosen = result.value.defaultModelId;
        if (chosen !== null) {
          setDefaultModel(chosen);
          setDraft((current) => (current.model === "" ? { ...current, model: chosen } : current));
        }
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setModelsError(failureText(result.failure));
    },
  );

  // #763: From scratch puts the cursor in the name, once the editor gave its title the focus as it opened; With Metis,
  // Metis's tab gives its composer the focus, and an edit keeps it on the title.
  const startsFromScratch = agent === null && !withMetis;
  useEffect(() => {
    if (startsFromScratch) document.getElementById("agent-name")?.focus();
  }, [startsFromScratch]);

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
    // #756: the Collections the person reads, whose names also name the review's changes.
    void fetchCollections(client, controller.signal).then(
      (result) =>
        controller.signal.aborted ||
        (result.ok
          ? listCollections(result.value.collections)
          : result.failure === "unauthenticated"
            ? onSignedOut()
            : setCollections("failed")),
    );
    // The Connection of each Collection, for its mark and its origin: the data sources are an Owner's to read.
    if (readsDataSources.current) {
      void fetchDataSources(client, controller.signal).then(
        (result) => controller.signal.aborted || (result.ok && setDataSources(result.value.dataSources)),
      );
    }
    return () => controller.abort();
  }, [client, onSignedOut]);

  // Who is affected: read when the review opens, so it names the Rooms as they are when the person saves.
  const agentId = agent?.id;
  const reviewOpen = reviewing !== null;
  const reviewingKnowledge = reviewing?.collectionIds !== undefined;
  useEffect(() => {
    if (!reviewOpen || agentId === undefined || reviewingKnowledge) return;
    const controller = new AbortController();
    setRooms(null);
    void fetchAgentRooms(client, agentId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setRooms(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setRooms("failed");
    });
    return () => controller.abort();
  }, [client, agentId, reviewOpen, reviewingKnowledge, onSignedOut]);

  // #762 (ADR-0083): Metis reads the agent as the form holds it, cut to what an agent may hold.
  const metis = useMetisConversation({
    failureText,
    onSignedOut,
    ask: (messages) =>
      assistAgent(client, {
        draft: {
          name: draft.name.slice(0, 30),
          description: draft.description.slice(0, DESCRIPTION_MAX),
          instructions: draft.instructions.slice(0, 20_000),
          model: draft.model,
          toolIds,
          skillIds,
          collectionIds,
        },
        messages,
      }),
  });
  const talked = metis.turns.length > 0;

  // A move inside Work with unsaved changes, or a conversation with Metis (#762), waits for Discard changes?; closing the
  // tab asks the browser's question.
  const losing = dirty || talked;
  useEffect(() => {
    if (!losing) return;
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
  }, [losing, guardLeave]);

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

  const collectionName = (id: string) => collectionNames.get(id) ?? id;

  /** What a suggestion of Metis changes in the form as it is now. */
  function viewOf(suggestion: AgentSuggestion): SuggestionView {
    const nothing = "Already as suggested";
    // The card's label is the change's: one name for both.
    const said = (label: string, changesOf: (label: string) => ConfigurationChange[]) => ({
      label,
      detail: changesOf(label)[0]?.detail ?? nothing,
    });
    switch (suggestion.field) {
      case "instructions":
        return { label: "Instructions", before: draft.instructions, after: suggestion.value };
      case "name":
        return said("Name", (label) => textChange(label, draft.name, suggestion.value));
      case "description":
        return said("Description", (label) => textChange(label, draft.description, suggestion.value));
      case "model":
        return {
          label: "Model",
          detail:
            draft.model === suggestion.value
              ? nothing
              : `${draft.model === "" ? "Not chosen" : modelName(draft.model)} → ${modelName(suggestion.value)}`,
        };
      case "toolIds":
        return said("Tools", (label) => selectionChange(label, toolIds, suggestion.value, toolName));
      case "skillIds":
        return said("Skills", (label) => selectionChange(label, skillIds, suggestion.value, skillName));
      case "collectionIds":
        return said("Knowledge", (label) => selectionChange(label, collectionIds, suggestion.value, collectionName));
    }
  }

  /** Puts Metis's suggestion in the form, as if the person typed or picked it; nothing is saved. */
  function apply(suggestion: AgentSuggestion) {
    switch (suggestion.field) {
      case "toolIds":
        changeCapabilities({ toolIds: suggestion.value, skillIds, collectionIds });
        return;
      case "skillIds":
        changeCapabilities({ toolIds, skillIds: suggestion.value, collectionIds });
        return;
      case "collectionIds":
        changeCapabilities({ toolIds, skillIds, collectionIds: suggestion.value });
        return;
      default:
        change(suggestion.field, suggestion.value);
    }
  }

  function change(key: AgentField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function changeCapabilities(next: Capabilities) {
    setToolIds(next.toolIds);
    setSkillIds(next.skillIds);
    setCollectionIds(next.collectionIds);
    setToolsError(null);
    setSkillsError(null);
    setCollectionsError(null);
  }

  function focusField(key: AgentField | undefined) {
    // Capability-only errors have no input: an empty match leaves the current focus unchanged.
    document.querySelectorAll<HTMLElement>(`#agent-${key}`).forEach((input) => {
      input.focus();
      input.scrollIntoView({ block: "center" });
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (keepsUnavailable) {
      setErrors({ model: unavailableText });
      focusField("model");
      return;
    }
    // The same rules the API applies, so a refused field never leaves the page. The Tools go only when they changed:
    // left out, the API keeps the agent's (#384).
    // #645: the Skills likewise.
    const checked = AgentBody.safeParse({
      ...draft,
      // #1302: left out, the API keeps the agent's level (a new agent's is `low`).
      ...(reasoningChanged && { reasoningLevel }),
      ...(toolsChanged && { toolIds }),
      ...(skillsChanged && { skillIds }),
      // #756: the Collections likewise.
      ...(collectionsChanged && { collectionIds }),
    });
    if (!checked.success) {
      const found: Partial<Record<AgentField, string>> = {};
      let toolsIssue: string | null = null;
      let skillsIssue: string | null = null;
      let collectionsIssue: string | null = null;
      for (const issue of checked.error.issues) {
        const key = FIELDS.find((field) => field === issue.path[0]);
        if (key !== undefined) found[key] ??= issue.message;
        else if (issue.path[0] === "toolIds") toolsIssue ??= issue.message;
        else if (issue.path[0] === "skillIds") skillsIssue ??= issue.message;
        // The only field of the body left.
        else collectionsIssue ??= issue.message;
      }
      setErrors(found);
      setToolsError(toolsIssue);
      setSkillsError(skillsIssue);
      setCollectionsError(collectionsIssue);
      const first = FIELDS.find((key) => found[key] !== undefined);
      focusField(first);
      return;
    }
    setReviewing(checked.data);
  }

  async function save(body: AgentBody) {
    setSubmitting(true);
    setSubmitError(null);
    const result = agent === null ? await createAgent(client, body) : await editAgent(client, agent.id, body);
    setSubmitting(false);
    if (result.ok) {
      onSaved();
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
    else if (field === "collectionIds") setCollectionsError(message);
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
          ...(reasoningChanged
            ? [
                {
                  label: "Reasoning",
                  detail: `${reasoningName(initialReasoning)} → ${reasoningName(reasoningLevel)}`,
                },
              ]
            : []),
          ...selectionChange("Tools", initialTools, toolIds, toolName),
          ...selectionChange("Skills", initialSkills, skillIds, skillName),
          ...selectionChange("Knowledge", initialCollections, collectionIds, collectionName),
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
  const title = agent === null ? "Create new agent" : `Edit ${agent.name}`;
  const section = "flex flex-col gap-3";
  const heading = "text-sm leading-normal font-semibold";

  return (
    <EditorLayout
      title={title}
      banner={banner}
      // #762: Metis first; a new agent With Metis opens on it, ready to write to it (#763).
      openTab={withMetis ? "Metis" : "Summary"}
      tabs={[
        {
          label: "Metis",
          content: (
            <MetisTab
              conversation={metis}
              greeting="Not sure where to start? Tell me what this agent should do and I'll draft the instructions and pick its capabilities."
              viewOf={viewOf}
              onApply={apply}
            />
          ),
        },
        {
          label: "Summary",
          content: (
            <AgentSummary
              name={draft.name}
              description={draft.description}
              model={draft.model === "" ? null : modelName(draft.model)}
              tools={toolIds.length}
              saved={agent && { id: agent.id, name: agent.name }}
              onTry={onTry}
            />
          ),
        },
      ]}
    >
      {/* No box of its own: the form fills the editor's column. */}
      <div className="contents">
        <form aria-label={title} noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">
            <div className="mx-auto flex max-w-200 flex-col gap-8">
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
                  {/* #1225: narrows the picker's models; the one chosen stays in it. */}
                  <Input
                    type="search"
                    aria-label="Search models"
                    placeholder="Search models"
                    value={modelSearch}
                    disabled={submitting}
                    onChange={(event) => setModelSearch(event.target.value)}
                  />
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
                      {modelGroups(models, modelSearch, draft.model).map((group) => (
                        <optgroup key={group.provider} label={group.name}>
                          {group.models.map((model) => (
                            <option key={model.id} value={model.id} className="text-foreground">
                              {model.name}
                            </option>
                          ))}
                        </optgroup>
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
                <Field className="gap-2">
                  <FieldLabel htmlFor="agent-reasoning" className="text-13 leading-5 font-medium">
                    Reasoning
                  </FieldLabel>
                  <div className="relative">
                    <select
                      id="agent-reasoning"
                      aria-describedby="agent-reasoning-hint"
                      value={reasoningLevel}
                      disabled={submitting}
                      onChange={(event) => {
                        const chosen = REASONING_LEVELS.find((each) => each.value === event.target.value);
                        if (chosen) setReasoningLevel(chosen.value);
                      }}
                      className="h-10 w-full appearance-none rounded-lg border border-input bg-transparent pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {REASONING_LEVELS.map((each) => (
                        <option key={each.value} value={each.value} className="text-foreground">
                          {each.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute top-3 right-3 size-4 text-muted-foreground"
                    />
                  </div>
                  <FieldDescription id="agent-reasoning-hint" className="text-xs leading-normal">
                    How much the model thinks before it answers. More is slower and costs more; a model that cannot
                    reason at this level uses the nearest one it can.
                  </FieldDescription>
                </Field>
              </section>
              <CapabilitiesBlock
                tools={tools}
                skills={skills}
                collections={collections}
                dataSources={dataSources}
                agent={agent}
                selected={{ toolIds, skillIds, collectionIds }}
                onChange={changeCapabilities}
                disabled={submitting}
                errors={[toolsError, skillsError, collectionsError].filter((error) => error !== null)}
                workspaceName={workspaceName}
                canOpenLibrary={canOpenTools}
                go={go}
              />
              {/* ADR-0169: saved on its own, not with the version: it is access, and applies at once. */}
              {agent !== null && (
                <section className={section}>
                  <h2 className={heading}>Who can talk to this agent</h2>
                  <AgentTalkAudience
                    client={client}
                    agentId={agent.id}
                    agentName={agent.name}
                    failureText={failureText}
                    onSignedOut={onSignedOut}
                  />
                </section>
              )}
              {/* ADR-0168: an Owner narrows the saved agent's level on each of its Tools, at once. */}
              {canOpenTools && agent !== null && (
                <ToolAccessLevels
                  key={agent.version}
                  client={client}
                  by={{ agentId: agent.id }}
                  failureText={failureText}
                  onSignedOut={onSignedOut}
                />
              )}
            </div>
          </div>
          <footer className="flex items-center justify-between gap-3 border-t border-border px-7 py-3">
            <Button type="button" variant="outline" onClick={() => go(AGENTS_PATH)} disabled={submitting}>
              Cancel
            </Button>
            <div className="flex items-center gap-3">
              {dirty && <span className="text-xs leading-normal text-muted-foreground">Unsaved changes</span>}
              {submitError !== null && reviewing === null && <Notice>{submitError}</Notice>}
              {/* An existing agent has nothing to review until something changed. */}
              <Button type="submit" disabled={submitting || locked || (agent !== null && !dirty)}>
                {submitting && reviewing === null && <Spinner aria-hidden="true" />}
                {agent === null ? "Review configuration" : "Review changes"}
              </Button>
            </div>
          </footer>
        </form>
      </div>
      <FormDialog
        open={reviewing !== null}
        onClose={() => setReviewing(null)}
        onCloseAutoFocus={() => focusField(FIELDS.find((key) => errors[key] !== undefined))}
        title={agent === null ? "Review agent" : "Review changes"}
        description={
          agent === null
            ? "Confirm the configuration before making this agent available."
            : `Saving creates version ${agent.version + 1} of ${draft.name.trim()}.`
        }
        submitLabel={agent === null ? "Create agent" : "Save"}
        submittingText="Saving…"
        onSubmit={() => reviewing && void save(reviewing)}
        submitting={submitting}
        dirty={false}
        submitError={submitError}
        size="medium"
      >
        <div className="flex flex-col gap-5">
          {agent === null ? (
            <dl className="grid grid-cols-[--spacing(28)_minmax(0,1fr)] gap-x-3 gap-y-2 text-13 leading-5">
              {[
                ["Name", draft.name.trim()],
                ["Description", draft.description.trim() || "None"],
                ["Instructions", draft.instructions.trim()],
                ["Model", modelName(draft.model)],
                ["Reasoning", reasoningName(reasoningLevel)],
                ["Tools", toolIds.map(toolName).join(", ") || "None"],
                ["Skills", skillIds.map(skillName).join(", ") || "None"],
                ["Knowledge", collectionIds.map(collectionName).join(", ") || "None"],
              ].map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="whitespace-pre-wrap break-words">{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <>
              <ConfigurationChanges changes={changes} />
              {reviewing?.collectionIds !== undefined ? (
                <AgentKnowledgeImpact
                  client={client}
                  agentId={agent.id}
                  agentName={reviewing.name}
                  collectionIds={reviewing.collectionIds}
                  failureText={failureText}
                  onSignedOut={onSignedOut}
                />
              ) : (
                <WhoIsAffected rooms={rooms} />
              )}
            </>
          )}
        </div>
      </FormDialog>
      <ConfirmDialog
        open={leavingTo !== null}
        onClose={() => setLeavingTo(null)}
        title={dirty ? "Discard changes?" : "Close the editor?"}
        description={
          dirty && talked
            ? "What you changed in this agent and your conversation with Metis will be lost."
            : dirty
              ? "What you changed in this agent will be lost."
              : "Your conversation with Metis will be lost."
        }
        confirmLabel="Discard"
        // Discarding is immediate: it never shows as on its way.
        submittingLabel="Discarding…"
        submittingText="Discarding the changes…"
        onConfirm={() => leavingTo !== null && leave(leavingTo)}
        submitting={false}
        submitError={null}
      />
    </EditorLayout>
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
    <aside aria-label="Agent summary" className="flex min-h-full flex-col gap-4 bg-muted/40 px-6 py-8">
      <div className="flex flex-col items-center gap-2 text-center">
        {shown === "" ? (
          <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Bot aria-hidden className="size-4" />
          </span>
        ) : (
          <Avatar kind="agent" agentId={saved?.id} name={shown} />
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
        {/* ADR-0082: the knowledge is the agent's, not the Room's. */}
        In a Room, the agent answers when someone mentions it, with its own knowledge.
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

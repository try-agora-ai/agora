import {
  AgentBody,
  type AgentResponse,
  type AgentToolChoiceListResponse,
  type ModelListResponse,
} from "@agora/contracts";
import { ChevronDown, Wrench } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { TOOLS_PATH } from "@/lib/route.ts";
import { markOf } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { ToolOption } from "./tool-option.tsx";

// The text fields; the Tools are picked in their own section (#390).
type AgentField = Exclude<keyof AgentBody, "toolIds">;

/** Why the API refused to save, on a field (`name`, `toolIds`) or on none. */
export type AgentSaveRefusal = { field: keyof AgentBody | null; message: string };

type Props = {
  /** `null` creates an agent; an agent opens it for editing. */
  agent: AgentResponse | null;
  models: ModelListResponse["models"];
  modelNotice?: ReactNode;
  /** #390: the workspace's Tools to pick (`GET /agents/tools`); left out while they are read, `"failed"` if not read. */
  tools?: AgentToolChoiceListResponse["tools"] | "failed";
  /** The workspace's name, which the Tools section names when it has none. */
  workspaceName?: string;
  /** #647: Library → Tools, which the empty Tools section links to; left out for who may not open it (not an Owner). */
  onOpenTools?: () => void;
  onClose: () => void;
  /** Resolves with the refusal to show, or `null` when the agent was saved. */
  onSave: (body: AgentBody) => Promise<AgentSaveRefusal | null>;
};

type Draft = Record<AgentField, string>;

const FIELDS: readonly AgentField[] = ["name", "description", "instructions", "model"];

const EMPTY: Draft = { name: "", description: "", instructions: "", model: "" };

const draftOf = (agent: AgentResponse | null): Draft =>
  agent === null
    ? EMPTY
    : { name: agent.name, description: agent.description, instructions: agent.instructions, model: agent.model.id };

// The limit of the contract, so the hint and the API never disagree.
const DESCRIPTION_MAX = AgentBody.shape.description.maxLength ?? 160;

const FIELD_CLASS = "h-auto px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * The form of the agent catalog (#16): create, or edit every field, the name included, as form.pen of
 * design/178-agents-library draws it on Overlay / Dialog (Kind=Form, Size=Medium) and Controls / Form field. Leaving
 * with changes asks before throwing them away.
 */
export function AgentFormDialog({
  agent,
  models,
  modelNotice,
  tools,
  workspaceName,
  onOpenTools,
  onClose,
  onSave,
}: Props) {
  const initial = draftOf(agent);
  const initialTools = agent?.tools.map((tool) => tool.id) ?? [];
  const [draft, setDraft] = useState<Draft>(initial);
  const [toolIds, setToolIds] = useState<string[]>(initialTools);
  const [errors, setErrors] = useState<Partial<Record<AgentField, string>>>({});
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** Where the person goes once the changes are thrown away: `onClose`, or Library → Tools. */
  const [discarding, setDiscarding] = useState<(() => void) | null>(null);
  const toolsChanged =
    toolIds.length !== initialTools.length || toolIds.some((toolId) => !initialTools.includes(toolId));
  const dirty = FIELDS.some((key) => draft[key] !== initial[key]) || toolsChanged;

  function toggleTool(toolId: string) {
    setToolIds((current) =>
      current.includes(toolId) ? current.filter((other) => other !== toolId) : [...current, toolId],
    );
    setToolsError(null);
  }
  // #646: a model the environment no longer offers stays shown on the agent that uses it, not choosable: the API
  // refuses to save it, so the form says so and asks for another. Before the models are read, none is unavailable.
  const unavailable =
    agent !== null && models.length > 0 && !models.some((model) => model.id === agent.model.id) ? agent.model : null;
  const unavailableText = `${unavailable?.name} isn't available in this workspace anymore. Choose another model.`;
  const keepsUnavailable = unavailable !== null && draft.model === unavailable.id;

  function change(key: AgentField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function leave(to: () => void) {
    if (dirty) setDiscarding(() => to);
    else to();
  }

  const close = () => leave(onClose);

  async function submit() {
    if (keepsUnavailable) {
      setErrors({ model: unavailableText });
      return;
    }
    // The same rules the API applies, so a refused field never leaves the form. The Tools go only when they changed:
    // left out, the API keeps the agent's (#384).
    const checked = AgentBody.safeParse(toolsChanged ? { ...draft, toolIds } : draft);
    if (!checked.success) {
      const found: Partial<Record<AgentField, string>> = {};
      let toolsIssue: string | null = null;
      for (const issue of checked.error.issues) {
        const key = FIELDS.find((field) => field === issue.path[0]);
        if (key !== undefined) found[key] ??= issue.message;
        else if (issue.path[0] === "toolIds") toolsIssue ??= issue.message;
      }
      setErrors(found);
      setToolsError(toolsIssue);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const refusal = await onSave(checked.data);
    setSubmitting(false);
    if (refusal === null) onClose();
    else if (refusal.field === null) setSubmitError(refusal.message);
    else if (refusal.field === "toolIds") setToolsError(refusal.message);
    else setErrors({ [refusal.field]: refusal.message });
  }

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

  return (
    <>
      <FormDialog
        open
        onClose={close}
        title={agent === null ? "New agent" : "Edit agent"}
        description={
          agent === null
            ? "An agent works with people in the Rooms it is added to, when someone mentions it."
            : "Saving creates a new version of this agent."
        }
        submitLabel={agent === null ? "Create agent" : "Save"}
        submittingText={agent === null ? "Creating…" : "Saving…"}
        onSubmit={submit}
        submitting={submitting}
        dirty={dirty}
        submitError={submitError}
        size="medium"
      >
        {/* design/379-tools: with Tools the form passes the dialog's 85% of the screen, so its body scrolls. */}
        <div className="-mx-1 flex max-h-[calc(85svh-13rem)] flex-col gap-4 overflow-y-auto px-1">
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
          <Field className="gap-2">
            {label("instructions", "Instructions")}
            <Textarea
              {...common("instructions")}
              readOnly={submitting}
              onChange={(event) => change("instructions", event.target.value)}
              placeholder="How the agent should work and answer"
              rows={6}
              className={cn(FIELD_CLASS, "min-h-36 max-h-60")}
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
            {modelNotice}
          </Field>
          <fieldset aria-labelledby="agent-tools-label" className="flex flex-col gap-2">
            {/* The group is named by "Tools" alone; the count beside it is read as its own text. */}
            <legend className="flex w-full items-baseline justify-between gap-2">
              <span id="agent-tools-label" className="text-13 leading-5 font-medium">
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
                Couldn't read the Tools of the workspace. Close and try again; the agent keeps the ones it has.
              </p>
            )}
            {Array.isArray(tools) && tools.length === 0 && (
              <div className="flex flex-col items-center gap-3 rounded-lg border border-border px-4 py-5 text-center">
                <Wrench aria-hidden className="size-5 text-muted-foreground" />
                <p className="text-13 leading-5 text-muted-foreground">
                  {`No tools in ${workspaceName ?? "this workspace"} yet. `}
                  {onOpenTools ? (
                    <>
                      Add one in{" "}
                      <a
                        href={TOOLS_PATH}
                        className="font-medium text-foreground underline underline-offset-4"
                        onClick={(event) => {
                          event.preventDefault();
                          leave(onOpenTools);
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
        </div>
      </FormDialog>
      <ConfirmDialog
        open={discarding !== null}
        onClose={() => setDiscarding(null)}
        title="Discard changes?"
        description="What you changed in this agent will be lost."
        confirmLabel="Discard"
        // Discarding is immediate: it never shows as on its way.
        submittingLabel="Discarding…"
        submittingText="Discarding the changes…"
        onConfirm={() => discarding?.()}
        submitting={false}
        submitError={null}
      />
    </>
  );
}

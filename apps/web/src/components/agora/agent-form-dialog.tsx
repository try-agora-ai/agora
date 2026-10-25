import { AgentBody, type AgentResponse, type ModelListResponse } from "@agora/contracts";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";

// #384: the Tools are chosen in their own section (#390); this form leaves them out, and the API keeps them.
type AgentField = Exclude<keyof AgentBody, "toolIds">;

/** Why the API refused to save, on a field (`name`) or on none. */
export type AgentSaveRefusal = { field: AgentField | null; message: string };

type Props = {
  /** `null` creates an agent; an agent opens it for editing. */
  agent: AgentResponse | null;
  models: ModelListResponse["models"];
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
export function AgentFormDialog({ agent, models, onClose, onSave }: Props) {
  const initial = draftOf(agent);
  const [draft, setDraft] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Partial<Record<AgentField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const dirty = FIELDS.some((key) => draft[key] !== initial[key]);
  // A model no longer offered stays selectable on the agent that uses it, so editing other fields keeps working.
  const offered =
    agent && !models.some((model) => model.id === agent.model.id)
      ? [...models, { ...agent.model, provider: "" }]
      : models;

  function change(key: AgentField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function close() {
    if (dirty) setDiscarding(true);
    else onClose();
  }

  async function submit() {
    // The same rules the API applies, so a refused field never leaves the form.
    const checked = AgentBody.safeParse(draft);
    if (!checked.success) {
      const found: Partial<Record<AgentField, string>> = {};
      for (const issue of checked.error.issues) {
        const key = FIELDS.find((field) => field === issue.path[0]);
        if (key !== undefined) found[key] ??= issue.message;
      }
      setErrors(found);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const refusal = await onSave(checked.data);
    setSubmitting(false);
    if (refusal === null) onClose();
    else if (refusal.field === null) setSubmitError(refusal.message);
    else setErrors({ [refusal.field]: refusal.message });
  }

  const hint = (key: AgentField, text: string) => (
    <FieldDescription
      id={`agent-${key}-hint`}
      role={errors[key] === undefined ? undefined : "alert"}
      className={cn("text-xs leading-normal", errors[key] !== undefined && "text-destructive")}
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
        <div className="flex flex-col gap-4">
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
                {offered.map((model) => (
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
            {hint("model", "The model that writes the agent's answers.")}
          </Field>
        </div>
      </FormDialog>
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title="Discard changes?"
        description="What you changed in this agent will be lost."
        confirmLabel="Discard"
        // Discarding is immediate: it never shows as on its way.
        submittingLabel="Discarding…"
        submittingText="Discarding the changes…"
        onConfirm={onClose}
        submitting={false}
        submitError={null}
      />
    </>
  );
}

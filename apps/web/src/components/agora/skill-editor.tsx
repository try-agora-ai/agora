import { type SkillAssistResponse, SkillBody, type SkillResponse } from "@agora/contracts";
import { Blocks } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  assistSkill,
  createSkill,
  editSkill,
  fetchTools,
  type SkillRefusal,
} from "@/lib/api.ts";
import { markOf } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import {
  type ConfigurationChange,
  ConfigurationChanges,
  selectionChange,
  textChange,
} from "./configuration-changes.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { EditorLayout, EditorSurface } from "./editor-surface.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { MetisTab, type SuggestionView, useMetisConversation } from "./metis-tab.tsx";
import { ToolOption } from "./tool-option.tsx";

type TextField = "name" | "description" | "whenToUse" | "instructions";
type Draft = Record<TextField, string> & { toolIds: string[] };
type Choice = { id: string; name: string; meta: string; serverUrl: string };
type SkillSuggestion = SkillAssistResponse["suggestions"][number];

type Props = {
  client: ApiClient;
  /** `null` creates a Skill; a Skill opens it for editing. */
  skill: SkillResponse | null;
  /**
   * #848: a new Skill that starts from what Metis proposed, saved through the proposal instead of `createSkill`, so the
   * proposal creates once. Nothing is saved until the review's Create skill.
   */
  proposed?: { draft: SkillBody; save: (body: SkillBody) => Promise<ApiResult<SkillResponse> | SkillRefusal> };
  /** #764: a new Skill opens on Metis (Create skill ▾ With Metis); From scratch and an edit, on Summary. */
  withMetis: boolean;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  onSaved: (skill: SkillResponse) => void;
};

const TEXT_FIELDS: readonly TextField[] = ["name", "description", "whenToUse", "instructions"];
const FIELDS: readonly (keyof Draft)[] = [...TEXT_FIELDS, "toolIds"];

const draftOf = (skill: SkillResponse | null): Draft => ({
  name: skill?.name ?? "",
  description: skill?.description ?? "",
  whenToUse: skill?.whenToUse ?? "",
  instructions: skill?.instructions ?? "",
  toolIds: skill?.tools.map((each) => each.id) ?? [],
});

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

const FIELD_CLASS = "h-auto px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * Prototype: the editor of `skills-library.tsx` (#645): name, description, when to use, instructions and, optionally,
 * Tools, then a review before anything is saved ("Review configuration" or "Review changes"), which
 * names the agents an edit reaches: their next requests use it (ADR-0080). #777: over the whole screen, as the agent's
 * editor (#741), with the Skill's Summary in the side panel. Picking a Tool grants nothing. A Skill has
 * no Collections: the knowledge is the agent's (ADR-0082).
 */
export function SkillEditor({ client, skill, proposed, withMetis, failureText, onSignedOut, onClose, onSaved }: Props) {
  // What a proposal said, less the Tools retired since: leaving them out is no change of the person's.
  const [proposal, setProposal] = useState<Draft | undefined>(proposed?.draft);
  const [toolsGone, setToolsGone] = useState(false);
  const initial = proposal ?? draftOf(skill);
  const [draft, setDraft] = useState<Draft>(initial);
  // ADR-0080: what the save will do is reviewed before anything is saved.
  const [reviewing, setReviewing] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [tools, setTools] = useState<Choice[] | "failed" | undefined>();
  // Trimmed, as What changed compares them: a space at the end is not a new version (#431). The API keeps them trimmed.
  const dirty =
    TEXT_FIELDS.some((key) => draft[key].trim() !== initial[key]) || !sameSet(draft.toolIds, initial.toolIds);

  useEffect(() => {
    const controller = new AbortController();
    void fetchTools(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        const known = new Set(result.value.tools.map((tool) => tool.id));
        setProposal((current) => {
          if (!current || current.toolIds.every((id) => known.has(id))) return current;
          const toolIds = current.toolIds.filter((id) => known.has(id));
          setToolsGone(true);
          setDraft((typed) => ({ ...typed, toolIds: typed.toolIds.filter((id) => known.has(id)) }));
          return { ...current, toolIds };
        });
        setTools(
          result.value.tools.map((tool) => ({
            id: tool.id,
            name: tool.name,
            serverUrl: tool.serverUrl,
            meta: `Audience: ${tool.audience?.name ?? "Workspace"}`,
          })),
        );
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setTools("failed");
    });
    return () => controller.abort();
  }, [client, onSignedOut]);

  function change(key: TextField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function toggle(id: string) {
    setDraft((current) => ({
      ...current,
      toolIds: current.toolIds.includes(id)
        ? current.toolIds.filter((other) => other !== id)
        : [...current.toolIds, id],
    }));
    setErrors((current) => ({ ...current, toolIds: undefined }));
  }

  // #764 (ADR-0083): Metis reads the Skill as the editor holds it, cut to what a Skill may hold.
  const metis = useMetisConversation({
    failureText,
    onSignedOut,
    ask: (messages) =>
      assistSkill(client, {
        draft: {
          name: draft.name.slice(0, 60),
          description: draft.description.slice(0, 180),
          whenToUse: draft.whenToUse.slice(0, 2_000),
          instructions: draft.instructions.slice(0, 20_000),
          toolIds: draft.toolIds,
        },
        messages,
      }),
  });
  const talked = metis.turns.length > 0;
  const losing = dirty || talked;

  // The X, Esc and Cancel: with changes or a conversation with Metis, the editor asks first, as the agent's (#741).
  function close() {
    if (losing) setDiscarding(true);
    else onClose();
  }

  // Closing the tab or reloading with changes or a conversation asks the browser's question.
  useEffect(() => {
    if (!losing) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [losing]);

  /** The same rules the API applies, so a refused field never leaves the editor. */
  function review() {
    const checked = SkillBody.safeParse(draft);
    if (!checked.success) {
      const found: Partial<Record<keyof Draft, string>> = {};
      for (const issue of checked.error.issues) {
        const key = FIELDS.find((field) => field === issue.path[0]);
        if (key !== undefined) found[key] ??= issue.message;
      }
      setErrors(found);
      return;
    }
    setSubmitError(null);
    setReviewing(true);
  }

  async function save() {
    setSubmitting(true);
    setSubmitError(null);
    const body = SkillBody.parse(draft);
    const result = proposed
      ? await proposed.save(body)
      : skill === null
        ? await createSkill(client, body)
        : await editSkill(client, skill.id, body);
    setSubmitting(false);
    if (result.ok) {
      onSaved(result.value);
      return;
    }
    if (result.failure === "unauthenticated") return onSignedOut();
    if (result.failure !== "refused") return setSubmitError(failureText(result.failure));
    const refusal: SkillRefusal = result;
    if (refusal.field === null) return setSubmitError(refusal.message);
    setErrors({ [refusal.field]: refusal.message });
    setReviewing(false);
  }

  const hint = (key: keyof Draft, text: string) => (
    <FieldDescription
      id={`skill-${key}-hint`}
      role={errors[key] === undefined ? undefined : "alert"}
      className={cn("text-xs leading-normal", errors[key] !== undefined && "text-destructive")}
    >
      {errors[key] ?? text}
    </FieldDescription>
  );
  const label = (key: TextField, text: string) => (
    <FieldLabel htmlFor={`skill-${key}`} className="text-13 leading-5 font-medium">
      {text}
    </FieldLabel>
  );
  const common = (key: TextField) => ({
    id: `skill-${key}`,
    value: draft[key],
    readOnly: submitting,
    "aria-invalid": errors[key] !== undefined,
    "aria-describedby": `skill-${key}-hint`,
    onChange: (event: { target: { value: string } }) => change(key, event.target.value),
    className: FIELD_CLASS,
  });
  // A Tool is added or taken away only from the list, so the list names every Tool of a change.
  const toolNames = new Map(Array.isArray(tools) ? tools.map((tool) => [tool.id, tool.name]) : []);
  const nameOf = (id: string) => toolNames.get(id) ?? id;
  const changes = [
    ...textChange("Name", initial.name, draft.name),
    ...textChange("Description", initial.description, draft.description),
    ...textChange("When to use", initial.whenToUse, draft.whenToUse, true),
    ...textChange("Instructions", initial.instructions, draft.instructions, true),
    ...selectionChange("Tools", initial.toolIds, draft.toolIds, nameOf),
  ];

  /** What a suggestion of Metis changes in the editor as it is now. */
  function viewOf(suggestion: SkillSuggestion): SuggestionView {
    // The card's label is the change's: one name for both.
    const said = (label: string, changesOf: (label: string) => ConfigurationChange[]) => ({
      label,
      detail: changesOf(label)[0]?.detail ?? "Already as suggested",
    });
    switch (suggestion.field) {
      case "instructions":
        return { label: "Instructions", before: draft.instructions, after: suggestion.value };
      case "name":
        return said("Name", (label) => textChange(label, draft.name, suggestion.value));
      case "description":
        return said("Description", (label) => textChange(label, draft.description, suggestion.value));
      case "whenToUse":
        return said("When to use", (label) => textChange(label, draft.whenToUse, suggestion.value));
      case "toolIds":
        return said("Tools", (label) => selectionChange(label, draft.toolIds, suggestion.value, nameOf));
    }
  }

  /** Puts Metis's suggestion in the editor, as if the person typed or picked it; nothing is saved. */
  function apply({ field, value }: SkillSuggestion) {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  const toolChoices = (
    <fieldset aria-labelledby="skill-toolIds-label" className="flex min-w-0 flex-col gap-2">
      <legend className="flex w-full items-baseline justify-between gap-2">
        <span id="skill-toolIds-label" className="text-13 leading-5 font-medium">
          Tools <span className="font-normal text-muted-foreground">Optional</span>
        </span>
        <span className="text-xs leading-normal text-muted-foreground">{`${draft.toolIds.length} selected`}</span>
      </legend>
      {tools === undefined && <Skeleton className="h-14" />}
      {tools === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          Couldn't read the Tools of the workspace. Close and try again; the skill keeps the ones it has.
        </p>
      )}
      {Array.isArray(tools) && tools.length === 0 && (
        <p className="text-xs leading-normal text-muted-foreground">No Tools in the workspace yet.</p>
      )}
      {Array.isArray(tools) && tools.length > 0 && (
        <ul aria-label="Tools of the workspace" className="flex flex-col rounded-lg border border-border p-1">
          {tools.map((choice) => (
            <ToolOption
              key={choice.id}
              provider={markOf(choice.serverUrl)}
              name={choice.name}
              meta={choice.meta}
              checked={draft.toolIds.includes(choice.id)}
              onToggle={() => toggle(choice.id)}
              disabled={submitting}
            />
          ))}
        </ul>
      )}
      {toolsGone && (
        <p className="text-xs leading-normal text-muted-foreground">
          A Tool Metis proposed is no longer available, so it was left out.
        </p>
      )}
      {errors.toolIds !== undefined && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          {errors.toolIds}
        </p>
      )}
    </fieldset>
  );

  const editing = skill !== null;
  const title = editing ? `Edit ${skill.name}` : "Create new skill";
  return (
    <EditorSurface onClose={close}>
      <EditorLayout
        title={title}
        // #764: Metis first, as in the agent's editor; a new Skill With Metis opens on it, ready to write to it.
        openTab={withMetis ? "Metis" : "Summary"}
        tabs={[
          {
            label: "Metis",
            content: (
              <MetisTab
                conversation={metis}
                greeting="Not sure where to start? Tell me what this skill should help with and I'll draft its instructions and pick its Tools."
                viewOf={viewOf}
                onApply={apply}
              />
            ),
          },
          { label: "Summary", content: <SkillSummary draft={draft} skill={skill} /> },
        ]}
      >
        <form
          aria-label={title}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">
            <div className="mx-auto flex max-w-200 flex-col gap-4">
              <Field className="gap-2">
                {label("name", "Name")}
                <Input {...common("name")} placeholder="e.g. Customer research" autoComplete="off" />
                {hint("name", "Agents and people see this name.")}
              </Field>
              <Field className="gap-2">
                {label("description", "Description")}
                <Input {...common("description")} placeholder="What does this skill help with?" autoComplete="off" />
                {hint("description", "Up to 180 characters.")}
              </Field>
              <Field className="gap-2">
                {label("whenToUse", "When to use")}
                <Textarea {...common("whenToUse")} placeholder="Use when the person asks to…" rows={3} />
                {hint("whenToUse", "The agent follows the skill when this applies.")}
              </Field>
              <Field className="gap-2">
                {label("instructions", "Instructions")}
                <Textarea
                  {...common("instructions")}
                  placeholder="Describe the steps, output and limits."
                  rows={7}
                  className="h-auto min-h-36 px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
                />
                {hint("instructions", "Added after the agent's own instructions.")}
              </Field>
              <p className="text-xs leading-normal text-muted-foreground">
                Picking a Tool doesn't grant access: a Room uses it only when it already allows it.
              </p>
              {toolChoices}
            </div>
          </div>
          <footer className="flex items-center justify-between gap-3 border-t border-border px-7 py-3">
            <Button type="button" variant="outline" onClick={close} disabled={submitting}>
              Cancel
            </Button>
            <div className="flex items-center gap-3">
              {dirty && <span className="text-xs leading-normal text-muted-foreground">Unsaved changes</span>}
              {/* A Skill that exists has nothing to review until something changed. */}
              <Button type="submit" disabled={submitting || (editing && !dirty)}>
                {editing ? "Review changes" : "Review configuration"}
              </Button>
            </div>
          </footer>
        </form>
        {/* ADR-0080: what an edit reaches is confirmed before anything is saved. */}
        <FormDialog
          open={reviewing}
          onClose={() => setReviewing(false)}
          title={editing ? "Review skill changes" : "Review skill"}
          description={
            editing
              ? "New requests from the agents that use it will follow these changes. Existing messages stay unchanged."
              : "Confirm the guidance and resources before making this skill available."
          }
          submitLabel={editing ? "Update skill" : "Create skill"}
          submittingText={editing ? "Updating…" : "Creating…"}
          onSubmit={() => void save()}
          submitting={submitting}
          submitError={submitError}
          size="medium"
        >
          <div className="flex flex-col gap-4">
            {editing ? (
              <ConfigurationChanges changes={changes} />
            ) : (
              <dl className="grid grid-cols-[--spacing(32)_minmax(0,1fr)] gap-x-3 gap-y-2 text-13 leading-5">
                <dt className="text-muted-foreground">Name</dt>
                <dd className="break-words">{draft.name.trim()}</dd>
                <dt className="text-muted-foreground">When to use</dt>
                <dd className="break-words">{draft.whenToUse.trim()}</dd>
                <dt className="text-muted-foreground">Tools</dt>
                <dd>{draft.toolIds.length === 0 ? "None" : draft.toolIds.map(nameOf).join(", ")}</dd>
              </dl>
            )}
            {editing && (
              <section aria-labelledby="skill-affected-label" className="flex flex-col gap-2">
                <h3 id="skill-affected-label" className="text-13 leading-5 font-medium">
                  Who is affected
                </h3>
                <p className="text-13 leading-5 text-muted-foreground">
                  {skill.usedBy.length === 0
                    ? "No agents use this skill yet."
                    : skill.usedBy.map((agent) => agent.name).join(", ")}
                </p>
              </section>
            )}
          </div>
        </FormDialog>
        <ConfirmDialog
          open={discarding}
          onClose={() => setDiscarding(false)}
          title={dirty ? "Discard skill changes?" : "Close the editor?"}
          description={
            dirty && talked
              ? "Your unsaved changes and your conversation with Metis will be lost."
              : dirty
                ? "Your unsaved changes will be lost."
                : "Your conversation with Metis will be lost."
          }
          confirmLabel="Discard"
          submittingLabel="Discarding…"
          submittingText="Discarding the changes…"
          onConfirm={onClose}
          submitting={false}
          submitError={null}
        />
      </EditorLayout>
    </EditorSurface>
  );
}

/** The side panel's Summary (#777): the Skill as agents and people will see it, as it is typed. */
function SkillSummary({ draft, skill }: { draft: Draft; skill: SkillResponse | null }) {
  const name = draft.name.trim();
  const description = draft.description.trim();
  const whenToUse = draft.whenToUse.trim();
  return (
    <aside aria-label="Skill summary" className="flex min-h-full flex-col gap-4 bg-muted/40 px-6 py-8">
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="flex size-8 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
          <Blocks aria-hidden className="size-4" />
        </span>
        <h2 className="text-base leading-6 font-semibold break-words">{name || "Your skill"}</h2>
        <span className="text-xs leading-normal text-muted-foreground">Workspace skill</span>
      </div>
      <p className="text-13 leading-5 break-words text-muted-foreground">
        {description || "Your description will appear here."}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-13 leading-5">
        <dt className="text-muted-foreground">When to use</dt>
        <dd className="break-words">{whenToUse || "Not set"}</dd>
        <dt className="text-muted-foreground">Tools</dt>
        <dd>{draft.toolIds.length || "None"}</dd>
        <dt className="text-muted-foreground">Used by</dt>
        <dd>{skill?.usedBy.length || "No agents"}</dd>
      </dl>
    </aside>
  );
}

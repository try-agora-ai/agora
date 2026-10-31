import { SkillBody, type SkillResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  type ApiFailure,
  createSkill,
  editSkill,
  fetchCollections,
  fetchTools,
  type SkillRefusal,
} from "@/lib/api.ts";
import { markOf } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { CollectionOption } from "./collection-option.tsx";
import { ConfigurationChanges, selectionChange, textChange } from "./configuration-changes.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { ToolOption } from "./tool-option.tsx";

type TextField = "name" | "description" | "whenToUse" | "instructions";
type Draft = Record<TextField, string> & { collectionIds: string[]; toolIds: string[] };
type Choice = { id: string; name: string; meta: string; serverUrl?: string };

type Props = {
  client: ApiClient;
  /** `null` creates a Skill; a Skill opens it for editing. */
  skill: SkillResponse | null;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  onSaved: (skill: SkillResponse) => void;
};

const TEXT_FIELDS: readonly TextField[] = ["name", "description", "whenToUse", "instructions"];
const FIELDS: readonly (keyof Draft)[] = [...TEXT_FIELDS, "collectionIds", "toolIds"];

const draftOf = (skill: SkillResponse | null): Draft => ({
  name: skill?.name ?? "",
  description: skill?.description ?? "",
  whenToUse: skill?.whenToUse ?? "",
  instructions: skill?.instructions ?? "",
  collectionIds: skill?.collections.map((each) => each.id) ?? [],
  toolIds: skill?.tools.map((each) => each.id) ?? [],
});

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

const FIELD_CLASS = "h-auto px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * Prototype: the editor of `skills-library.tsx` (#645): name, description, when to use, instructions and, optionally,
 * Collections and Tools, then a review before anything is saved ("Review configuration" or "Review changes"), which
 * names the agents an edit reaches: their next requests use it (ADR-0080). Picking a resource grants nothing.
 */
export function SkillEditor({ client, skill, failureText, onSignedOut, onClose, onSaved }: Props) {
  const initial = draftOf(skill);
  const [draft, setDraft] = useState<Draft>(initial);
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [collections, setCollections] = useState<Choice[] | "failed" | undefined>();
  const [tools, setTools] = useState<Choice[] | "failed" | undefined>();
  // Trimmed, as the API keeps them and as What changed compares them: a space at the end is not a new version (#431).
  const dirty =
    TEXT_FIELDS.some((key) => draft[key].trim() !== initial[key].trim()) ||
    !sameSet(draft.collectionIds, initial.collectionIds) ||
    !sameSet(draft.toolIds, initial.toolIds);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCollections(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setCollections(result.value.collections.map(({ id, name }) => ({ id, name, meta: "" })));
      else if (result.failure === "unauthenticated") onSignedOut();
      else setCollections("failed");
    });
    void fetchTools(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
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

  function toggle(key: "collectionIds" | "toolIds", id: string) {
    setDraft((current) => ({
      ...current,
      [key]: current[key].includes(id) ? current[key].filter((other) => other !== id) : [...current[key], id],
    }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function close() {
    if (step === "review") setStep("edit");
    else if (dirty) setDiscarding(true);
    else onClose();
  }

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
    setStep("review");
  }

  async function save() {
    setSubmitting(true);
    setSubmitError(null);
    const body = SkillBody.parse(draft);
    const result = skill === null ? await createSkill(client, body) : await editSkill(client, skill.id, body);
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
    setStep("edit");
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
  const nameOf = (choices: Choice[] | "failed" | undefined, id: string) =>
    (Array.isArray(choices) ? choices.find((each) => each.id === id)?.name : undefined) ??
    [...(skill?.collections ?? []), ...(skill?.tools ?? [])].find((each) => each.id === id)?.name ??
    "Unavailable";
  // A Collection the Skill has that the Library no longer offers (removed since): listed, checked, so it can be taken
  // away; the API refuses to save it again (`collection_not_found`).
  const withUnavailable = (choices: Choice[] | "failed" | undefined): Choice[] | "failed" | undefined =>
    Array.isArray(choices)
      ? [
          ...choices,
          ...(skill?.collections ?? [])
            .filter((each) => !choices.some((choice) => choice.id === each.id))
            .map((each) => ({ id: each.id, name: each.name, meta: "Unavailable · removed from the Library" })),
        ]
      : choices;
  const changes = [
    ...textChange("Name", initial.name, draft.name),
    ...textChange("Description", initial.description, draft.description),
    ...textChange("When to use", initial.whenToUse, draft.whenToUse, true),
    ...textChange("Instructions", initial.instructions, draft.instructions, true),
    ...selectionChange("Collections", initial.collectionIds, draft.collectionIds, (id) => nameOf(collections, id)),
    ...selectionChange("Tools", initial.toolIds, draft.toolIds, (id) => nameOf(tools, id)),
  ];

  const resources = (key: "collectionIds" | "toolIds", title: string, choices: Choice[] | "failed" | undefined) => (
    <fieldset aria-labelledby={`skill-${key}-label`} className="flex flex-col gap-2">
      <legend className="flex w-full items-baseline justify-between gap-2">
        <span id={`skill-${key}-label`} className="text-13 leading-5 font-medium">
          {title} <span className="font-normal text-muted-foreground">Optional</span>
        </span>
        <span className="text-xs leading-normal text-muted-foreground">{`${draft[key].length} selected`}</span>
      </legend>
      {choices === undefined && <Skeleton className="h-14" />}
      {choices === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          {`Couldn't read the ${title} of the workspace. Close and try again; the skill keeps the ones it has.`}
        </p>
      )}
      {Array.isArray(choices) && choices.length === 0 && (
        <p className="text-xs leading-normal text-muted-foreground">{`No ${title} in the workspace yet.`}</p>
      )}
      {Array.isArray(choices) && choices.length > 0 && (
        <ul aria-label={`${title} of the workspace`} className="flex flex-col rounded-lg border border-border p-1">
          {choices.map((choice) =>
            choice.serverUrl === undefined ? (
              <li key={choice.id}>
                <CollectionOption
                  name={choice.name}
                  meta={choice.meta}
                  state={draft[key].includes(choice.id) ? "checked" : "unchecked"}
                  onToggle={() => toggle(key, choice.id)}
                  disabled={submitting}
                />
              </li>
            ) : (
              <ToolOption
                key={choice.id}
                provider={markOf(choice.serverUrl)}
                name={choice.name}
                meta={choice.meta}
                checked={draft[key].includes(choice.id)}
                onToggle={() => toggle(key, choice.id)}
                disabled={submitting}
              />
            ),
          )}
        </ul>
      )}
      {errors[key] !== undefined && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          {errors[key]}
        </p>
      )}
    </fieldset>
  );

  const editing = skill !== null;
  return (
    <>
      <FormDialog
        open
        onClose={close}
        title={
          step === "review"
            ? editing
              ? "Review skill changes"
              : "Review skill"
            : editing
              ? "Edit skill"
              : "Create skill"
        }
        description={
          step === "review"
            ? editing
              ? "New requests from the agents that use it will follow these changes. Existing messages stay unchanged."
              : "Confirm the guidance and resources before making this skill available."
            : "Changes stay in this editor until you confirm."
        }
        submitLabel={
          step === "review"
            ? editing
              ? "Update skill"
              : "Create skill"
            : editing
              ? "Review changes"
              : "Review configuration"
        }
        submittingText={editing ? "Updating…" : "Creating…"}
        onSubmit={step === "review" ? () => void save() : review}
        submitting={submitting}
        submitDisabled={step === "edit" && editing && !dirty}
        dirty={dirty}
        submitError={submitError}
        size="medium"
      >
        {step === "edit" ? (
          <div className="-mx-1 flex max-h-[calc(85svh-13rem)] flex-col gap-4 overflow-y-auto px-1">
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
                className={cn(FIELD_CLASS, "min-h-36 max-h-60")}
              />
              {hint("instructions", "Added after the agent's own instructions.")}
            </Field>
            <p className="text-xs leading-normal text-muted-foreground">
              Picking a Collection or a Tool doesn't grant access: a Room uses them only when it already allows them.
            </p>
            {resources("collectionIds", "Collections", withUnavailable(collections))}
            {resources("toolIds", "Tools", tools)}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {editing ? (
              <ConfigurationChanges changes={changes} />
            ) : (
              <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-13 leading-5">
                <dt className="text-muted-foreground">Name</dt>
                <dd className="break-words">{draft.name.trim()}</dd>
                <dt className="text-muted-foreground">When to use</dt>
                <dd className="break-words">{draft.whenToUse.trim()}</dd>
                <dt className="text-muted-foreground">Collections</dt>
                <dd>
                  {draft.collectionIds.length === 0
                    ? "None"
                    : draft.collectionIds.map((id) => nameOf(collections, id)).join(", ")}
                </dd>
                <dt className="text-muted-foreground">Tools</dt>
                <dd>{draft.toolIds.length === 0 ? "None" : draft.toolIds.map((id) => nameOf(tools, id)).join(", ")}</dd>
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
        )}
      </FormDialog>
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title="Discard skill changes?"
        description="Your unsaved changes will be lost."
        confirmLabel="Discard"
        submittingLabel="Discarding…"
        submittingText="Discarding the changes…"
        onConfirm={onClose}
        submitting={false}
        submitError={null}
      />
    </>
  );
}

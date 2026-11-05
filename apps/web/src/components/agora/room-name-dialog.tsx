import { CreateRoomBody } from "@agora/contracts";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  submitLabel: string;
  submittingText: string;
  /** The name the field opens with: empty for a new Room, the current one to rename it. */
  initialName: string;
  /** Resolves with the message to show when the name was not saved, or `null` when it was. */
  onSubmit: (name: string) => Promise<string | null>;
  /** #801: the same dialog for what is not a Room's name: a conversation's title, with its own rule and words. */
  field?: { label: string; placeholder: string; maxLength: number; check: (name: string) => string | null };
};

// The limit of the contract, so the counter and the API never disagree.
const MAX_LENGTH = CreateRoomBody.shape.name.maxLength ?? 80;
// Figma: the n/80 counter shows from 70 characters on, and with the error.
const COUNTER_FROM = 70;

function roomNameProblem(name: string) {
  const checked = CreateRoomBody.safeParse({ name });
  if (checked.success) return null;
  // Stryker disable next-line OptionalChaining: a failed parse always has an issue, so the first one is never missing.
  // Stryker disable next-line StringLiteral: the same: this default is only for the type, and no parse reaches it.
  return checked.error.issues[0]?.message ?? "Check the Room name.";
}

/**
 * Figma: Room / New room dialog, on Overlay / Dialog: the name of a Room, to create it (#109) or to rename it (#115,
 * which has no design of its own and reuses this one, as the founder decided on 2026-10-15).
 */
export function RoomNameDialog({
  open,
  onClose,
  title,
  description,
  submitLabel,
  submittingText,
  initialName,
  onSubmit,
  field,
}: Props) {
  const [name, setName] = useState(initialName);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const length = name.trim().length;
  const maxLength = field?.maxLength ?? MAX_LENGTH;
  const counter = ` (${length}/${maxLength})`;

  function close() {
    setName(initialName);
    setRefusal(null);
    setSubmitError(null);
    onClose();
  }

  async function submit() {
    // The same rule the API applies, so a refused name never leaves the dialog.
    const problem = field ? field.check(name) : roomNameProblem(name);
    if (problem !== null) {
      setRefusal(length > maxLength ? problem + counter : problem);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const failure = await onSubmit(name);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title={title}
      description={description}
      submitLabel={submitLabel}
      submittingText={submittingText}
      onSubmit={submit}
      submitting={submitting}
      dirty={name !== initialName}
      submitError={submitError}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="room-name" className="text-13 leading-5 font-normal">
          {field?.label ?? "Name"}
        </FieldLabel>
        <Input
          id="room-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setRefusal(null);
          }}
          placeholder={field?.placeholder ?? "e.g. Product launch"}
          aria-invalid={refusal !== null}
          aria-describedby="room-name-hint"
          readOnly={submitting}
          autoComplete="off"
          // Figma: the error is the red border alone, without the focus-like ring.
          className="h-auto px-3 py-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
        />
        <FieldDescription
          id="room-name-hint"
          role={refusal === null ? undefined : "alert"}
          className={cn("text-xs leading-normal", refusal !== null && "text-destructive")}
        >
          {refusal ?? `Up to ${maxLength} characters.${length >= COUNTER_FROM ? counter : ""}`}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}

import { CreateRoomBody } from "@agora/contracts";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Resolves with the message to show when the Room was not created, or `null` when it was. */
  onCreate: (name: string) => Promise<string | null>;
};

// The limit of the contract, so the counter and the API never disagree.
const MAX_LENGTH = CreateRoomBody.shape.name.maxLength ?? 80;
// Figma: the n/80 counter shows from 70 characters on, and with the error.
const COUNTER_FROM = 70;

/** Figma: Room / New room dialog, on Overlay / Dialog. Only the name is asked; people and agents come later (#109). */
export function NewRoomDialog({ open, onClose, onCreate }: Props) {
  const [name, setName] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const length = name.trim().length;
  const counter = ` (${length}/${MAX_LENGTH})`;

  function close() {
    setName("");
    setRefusal(null);
    setSubmitError(null);
    onClose();
  }

  async function submit() {
    // The same rule the API applies, so a refused name never leaves the dialog.
    const checked = CreateRoomBody.safeParse({ name });
    if (!checked.success) {
      const message = checked.error.issues[0]?.message ?? "Check the Room name.";
      setRefusal(length > MAX_LENGTH ? message + counter : message);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const failure = await onCreate(name);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="New room"
      description="A Room is a shared conversation for people and agents. You will be its admin."
      submitLabel="Create room"
      submittingText="Creating…"
      onSubmit={submit}
      submitting={submitting}
      dirty={name !== ""}
      submitError={submitError}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="room-name" className="text-[13px] leading-5 font-normal">
          Name
        </FieldLabel>
        <Input
          id="room-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setRefusal(null);
          }}
          placeholder="e.g. Product launch"
          aria-invalid={refusal !== null}
          aria-describedby="room-name-hint"
          readOnly={submitting}
          autoComplete="off"
          // Figma: the error is the red border alone, without the focus-like ring.
          className="h-auto px-3 py-3 text-sm leading-[21px] aria-invalid:ring-0 md:text-sm"
        />
        <FieldDescription
          id="room-name-hint"
          role={refusal === null ? undefined : "alert"}
          className={cn("text-xs leading-[18px]", refusal !== null && "text-destructive")}
        >
          {refusal ?? `Up to ${MAX_LENGTH} characters.${length >= COUNTER_FROM ? counter : ""}`}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}

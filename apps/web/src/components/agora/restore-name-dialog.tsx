import { AgentName, type AgentResponse } from "@agora/contracts";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

/** Asks for a new name when another agent took this one's while it was archived. */
export function RestoreWithNameDialog({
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

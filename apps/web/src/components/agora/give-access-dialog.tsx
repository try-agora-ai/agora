import type { MemberResponse } from "@agora/contracts";
import { useState } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { collectionRole } from "./collection-presentation.ts";
import { FormDialog } from "./form-dialog.tsx";
import { PersonOption } from "./person-option.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  collectionName: string;
  /** The members of the workspace: Owners always have access, so they are not offered. */
  people: MemberResponse[];
  /** Who already has access: listed checked and dimmed, so it is not given twice. */
  withAccess: string[];
  /** Gives one person access; resolves with the message to show when it was not given, or `null`. */
  onGive: (userId: string, role: "reader" | "maintainer") => Promise<string | null>;
};

const selectedText = (count: number) =>
  `${count} selected. Owners always have access, so they aren't listed, and neither are pending invites.`;

/**
 * pen.dev: Give access of `access.pen` (design/241-library-collections), on Overlay / Dialog (Kind=Form,
 * Size=Medium): the people of the workspace, a Collections / Person option each.
 */
export function GiveAccessDialog({ open, onClose, collectionName, people, withAccess, onGive }: Props) {
  const [role, setRole] = useState<"reader" | "maintainer">("reader");
  const [chosen, setChosen] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  function close() {
    setChosen([]);
    setRole("reader");
    setSubmitError(null);
    onClose();
  }

  const toggle = (userId: string) =>
    setChosen((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    // One at a time, in the order chosen: whoever got access leaves the selection, so trying again sends the rest.
    for (const userId of chosen) {
      const failure = await onGive(userId, role);
      if (failure !== null) {
        setSubmitting(false);
        setSubmitError(failure);
        return;
      }
      setChosen((current) => current.filter((id) => id !== userId));
    }
    setSubmitting(false);
    close();
  }

  // An Owner reads every Collection by role; a Manager, like a member, reads what they are granted (ADR-0107).
  const offered = people.filter((person) => person.role !== "owner");
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={`Give access to ${collectionName}`}
      description={`Pick people of the workspace. They can use ${collectionName} and give it to the agents they edit.`}
      submitLabel="Give access"
      submittingText="Giving access…"
      onSubmit={submit}
      submitting={submitting}
      submitDisabled={chosen.length === 0}
      dirty={chosen.length > 0}
      submitError={submitError}
      size="medium"
    >
      <div className="flex min-h-0 flex-col gap-3">
        <Field>
          <FieldLabel htmlFor="collection-access-role">Access role</FieldLabel>
          <select
            id="collection-access-role"
            value={role}
            onChange={(event) => setRole(collectionRole(event.target.value))}
            disabled={submitting}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="reader">Reader</option>
            <option value="maintainer">Maintainer</option>
          </select>
          <p className="text-13 text-muted-foreground">
            Maintainers can edit the name and description and manage access to this Collection.
          </p>
        </Field>
        {offered.length === 0 ? (
          <p className="text-sm text-muted-foreground">Everyone in the workspace is an Owner.</p>
        ) : (
          <div className="flex max-h-[min(--spacing(93),45vh)] flex-col overflow-y-auto rounded-lg border border-border p-1">
            {offered.map((person) => (
              <PersonOption
                key={person.userId}
                name={person.name}
                email={person.email}
                photo={{ userId: person.userId, version: person.photoVersion }}
                state={
                  withAccess.includes(person.userId)
                    ? "has-access"
                    : chosen.includes(person.userId)
                      ? "checked"
                      : "unchecked"
                }
                onToggle={() => toggle(person.userId)}
                disabled={submitting}
              />
            ))}
          </div>
        )}
        <p className="text-13 leading-normal text-muted-foreground">{selectedText(chosen.length)}</p>
      </div>
    </FormDialog>
  );
}

import type { RoomCandidatesResponse } from "@agora/contracts";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { FormDialog } from "./form-dialog.tsx";
import { PersonAvatar } from "./person-avatar.tsx";

type Person = RoomCandidatesResponse["people"][number];

type Props = {
  open: boolean;
  onClose: () => void;
  roomName: string;
  workspaceName: string;
  /** The people of the workspace outside the Room, or the message to show when they could not be read. */
  loadCandidates: () => Promise<Person[] | string>;
  /** Adds one person; resolves with the message to show when they were not added, or `null`. */
  onAdd: (userId: string) => Promise<string | null>;
  /** Everyone chosen was added. */
  onAdded: () => void;
};

const labelOf = (count: number) => {
  if (count === 0) return "Add members";
  return count === 1 ? "Add 1 member" : `Add ${count} members`;
};

/**
 * Figma: Room / Members / Add people and agents (374:21730), on Overlay / Dialog (Kind=Form, Size=Medium). Only
 * the people section for now: adding agents comes with #17.
 */
export function AddPeopleDialog({ open, onClose, roomName, workspaceName, loadCandidates, onAdd, onAdded }: Props) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPeople(null);
    void loadCandidates().then((loaded) => {
      if (!current) return;
      if (typeof loaded === "string") setSubmitError(loaded);
      else setPeople(loaded);
    });
    return () => {
      current = false;
    };
  }, [open, loadCandidates]);

  function close() {
    setQuery("");
    setChosen([]);
    setSubmitError(null);
    onClose();
  }

  function toggle(userId: string) {
    setChosen((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    // One at a time, in the order chosen: whoever was added leaves the selection, so trying again sends the rest.
    for (const userId of chosen) {
      const failure = await onAdd(userId);
      if (failure !== null) {
        setSubmitting(false);
        setSubmitError(failure);
        return;
      }
      setChosen((current) => current.filter((id) => id !== userId));
    }
    setSubmitting(false);
    onAdded();
    close();
  }

  const needle = query.trim().toLowerCase();
  const shown = (people ?? []).filter(
    (person) => person.name.toLowerCase().includes(needle) || person.email.toLowerCase().includes(needle),
  );

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Add people"
      description={`Add members to ${roomName}.`}
      submitLabel={labelOf(chosen.length)}
      submittingText="Adding…"
      onSubmit={submit}
      submitting={submitting}
      submitDisabled={chosen.length === 0}
      dirty={query !== "" || chosen.length > 0}
      submitError={submitError}
      size="medium"
    >
      <div className="flex min-h-0 flex-col gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor="add-people-search" className="text-[13px] leading-5 font-normal">
            Search
          </FieldLabel>
          <Input
            id="add-people-search"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search people by name or email"
            aria-describedby="add-people-hint"
            autoComplete="off"
            // Figma: Controls / Form field, the same input as New room's.
            className="h-auto px-3 py-3 text-sm leading-[21px] md:text-sm"
          />
          <FieldDescription id="add-people-hint" className="text-xs leading-[18px]">
            Only admins can add members. Everyone added sees the whole conversation.
          </FieldDescription>
        </Field>
        <div className="flex max-h-[min(344px,40vh)] flex-col gap-2 overflow-y-auto">
          <p className="text-xs leading-[18px] font-medium text-muted-foreground">
            {`People in ${workspaceName} workspace`.toUpperCase()}
          </p>
          {people !== null && shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {people.length === 0
                ? "Everyone in the workspace is already in this Room."
                : "No one matches the search."}
            </p>
          )}
          {shown.map((person) => {
            const selected = chosen.includes(person.userId);
            return (
              <label
                key={person.userId}
                className="flex h-13 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => toggle(person.userId)}
                  disabled={submitting}
                  className="sr-only"
                />
                <span className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2">
                  <PersonAvatar name={person.name} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm leading-[21px] font-medium">{person.name}</span>
                    <span className="truncate text-xs leading-[18px] text-muted-foreground">{person.email}</span>
                  </span>
                </span>
                <span className="flex size-5 shrink-0 items-center justify-center text-primary" aria-hidden>
                  {selected && <Check className="size-5" />}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    </FormDialog>
  );
}

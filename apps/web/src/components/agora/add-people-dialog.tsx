import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { AddFailure, Candidates } from "@/hooks/use-room-members.ts";
import { listOf } from "@/lib/collections.ts";
import { CandidateRow } from "./candidate-row.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Person = Candidates["people"][number];

type Props = {
  open: boolean;
  onClose: () => void;
  roomName: string;
  workspaceName: string;
  /** The people of the workspace outside the Room and what the Room requires, or the message to show. */
  loadCandidates: (signal: AbortSignal) => Promise<Candidates | string>;
  /** Adds one person; resolves with why they were not added, or `null`. */
  onAdd: (userId: string) => Promise<AddFailure | null>;
  /** "Request access" (#309): resolves with the Collections asked for, or the message to show. */
  onRequestAccess: (userId: string) => Promise<{ requested: string[] } | string>;
};

const labelOf = (count: number) => {
  if (count === 0) return "Add members";
  return count === 1 ? "Add 1 member" : `Add ${count} members`;
};

/** "launch-plan uses Product docs and Sales playbook. Only people with access to both can join." */
function requirementText(roomName: string, requirement: string[]) {
  const whom = requirement.length === 1 ? "it" : requirement.length === 2 ? "both" : "all of them";
  return `${roomName} uses ${listOf(requirement)}. Only people with access to ${whom} can join.`;
}

/**
 * Figma: Room / Members / Add people and agents (374:21730), on Overlay / Dialog (Kind=Form, Size=Medium). Only
 * the people section for now: adding agents comes with #17. #309, pen.dev (design/299-room-access, access.pen): the
 * rule of the Room above the list, and a Room / Candidate row each, who lacks a Collection it requires turned off with
 * Request access (Missing access, Access requested); losing access after being chosen is the Submit error that names
 * the Collection (Refused after choosing).
 */
export function AddPeopleDialog({
  open,
  onClose,
  roomName,
  workspaceName,
  loadCandidates,
  onAdd,
  onRequestAccess,
}: Props) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [requirement, setRequirement] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Who asked for, and the confirmation of the last request (design decision 2: the dialog stays open).
  const [requested, setRequested] = useState<string[]>([]);
  const [requesting, setRequesting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let current = true;
    setPeople(null);
    void loadCandidates(controller.signal).then((loaded) => {
      if (!current) return;
      if (typeof loaded === "string") setSubmitError(loaded);
      else {
        setPeople(loaded.people);
        setRequirement(loaded.requirement);
      }
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [open, loadCandidates]);

  function close() {
    setQuery("");
    setChosen([]);
    setSubmitError(null);
    setRequested([]);
    setNotice(null);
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
        if (typeof failure === "string") {
          setSubmitError(failure);
          return;
        }
        // #303: they lost access after being chosen; their row turns to Missing access and leaves the selection.
        const person = (people ?? []).find((each) => each.userId === userId);
        setPeople((current) =>
          (current ?? []).map((each) =>
            each.userId === userId ? { ...each, missingCollections: failure.missing } : each,
          ),
        );
        setChosen((current) => current.filter((id) => id !== userId));
        const lost = listOf(failure.missing.map((collection) => collection.name));
        setSubmitError(`${person?.name ?? "This person"} lost access to ${lost}, so they weren't added.`);
        return;
      }
      setChosen((current) => current.filter((id) => id !== userId));
    }
    setSubmitting(false);
    close();
  }

  async function request(person: Person) {
    setRequesting(person.userId);
    setSubmitError(null);
    const answer = await onRequestAccess(person.userId);
    setRequesting(null);
    if (typeof answer === "string") {
      setSubmitError(answer);
      return;
    }
    setRequested((current) => [...current, person.userId]);
    setNotice(`We emailed the Owners. ${person.name} can join once they have access to ${listOf(answer.requested)}.`);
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
          <FieldLabel htmlFor="add-people-search" className="text-13 leading-5 font-normal">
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
            className="h-auto px-3 py-3 text-sm leading-normal md:text-sm"
          />
          <FieldDescription id="add-people-hint" className="text-xs leading-normal">
            Only admins can add members. Everyone added sees the whole conversation.
          </FieldDescription>
        </Field>
        {notice !== null && <Notice variant="info">{notice}</Notice>}
        {/* access.pen has no cap: this one keeps the dialog on screen and still fits the design's four rows (342 px) at 900 px. */}
        <div className="flex max-h-[min(400px,45vh)] flex-col gap-1 overflow-y-auto">
          <div className="flex flex-col gap-1">
            <p className="text-xs leading-normal font-medium text-muted-foreground">
              {`People in ${workspaceName} workspace`.toUpperCase()}
            </p>
            {requirement.length > 0 && (
              <p className="text-xs leading-normal text-muted-foreground">{requirementText(roomName, requirement)}</p>
            )}
          </div>
          {people !== null && shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {people.length === 0
                ? "Everyone in the workspace is already in this Room."
                : "No one matches the search."}
            </p>
          )}
          <ul className="flex flex-col gap-1">
            {shown.map((person) => {
              const lacks = person.missingCollections.map((collection) => collection.name);
              const state =
                lacks.length > 0
                  ? requested.includes(person.userId)
                    ? "requested"
                    : "missing-access"
                  : chosen.includes(person.userId)
                    ? "checked"
                    : "unchecked";
              return (
                <CandidateRow
                  key={person.userId}
                  name={person.name}
                  email={person.email}
                  state={state}
                  missing={lacks.length > 0 ? `No access to ${listOf(lacks)}` : undefined}
                  onToggle={() => toggle(person.userId)}
                  onRequest={() => void request(person)}
                  requesting={requesting === person.userId}
                  disabled={submitting}
                />
              );
            })}
          </ul>
        </div>
      </div>
    </FormDialog>
  );
}

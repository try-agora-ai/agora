import type { CollectionAudienceImpactResponse } from "@agora/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { agentsKnowing, impactOf, restrictSummary } from "./collection-presentation.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";
import { PersonOption } from "./person-option.tsx";

type Impact = CollectionAudienceImpactResponse;

type Props = {
  open: boolean;
  onClose: () => void;
  collectionName: string;
  /** Who reads it only while it is open, and the agents that know it; `null` while it is read. */
  impact: Impact | null;
  /** Why the impact could not be read; Restrict waits for it. */
  impactError: string | null;
  impactPending: boolean;
  onRetryImpact: () => void;
  /** Restricts it; resolves with the message to show when it was not restricted, or `null`. */
  onRestrict: (keepUserIds: string[], removeUserIds: string[]) => Promise<string | null>;
};

/**
 * ADR-0104: restricting an open Collection, on Overlay / Dialog (Kind=Form, Size=Medium). Everyone who would lose
 * access is listed, a Collections / Person option each, with the Rooms they would be suspended in, and checked to keep
 * reading; nothing is sent before Restrict, and the server refuses if someone else would lose it.
 */
export function RestrictAudienceDialog({
  open,
  onClose,
  collectionName,
  impact,
  impactError,
  impactPending,
  onRetryImpact,
  onRestrict,
}: Props) {
  const [kept, setKept] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  function close() {
    setKept([]);
    setSubmitError(null);
    onClose();
  }

  const toggle = (userId: string) =>
    setKept((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));

  async function submit(people: Impact["people"]) {
    setSubmitting(true);
    setSubmitError(null);
    const ids = (keeps: boolean) =>
      people.filter((person) => kept.includes(person.id) === keeps).map((person) => person.id);
    const failure = await onRestrict(ids(true), ids(false));
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  // Stryker disable next-line ConditionalExpression: Restrict is disabled until the impact is read, so `true` sends the same.
  const restrict = () => impact && void submit(impact.people);

  return (
    <FormDialog
      open={open}
      onClose={close}
      title={`Restrict ${collectionName}?`}
      description="Only Owners, maintainers and people given access will read it. Check who keeps reading."
      submitLabel="Restrict"
      submittingText="Restricting…"
      onSubmit={restrict}
      submitting={submitting}
      submitDisabled={impact === null}
      dirty={kept.length > 0}
      submitError={submitError}
      size="medium"
    >
      {impactError !== null ? (
        <div className="flex flex-col items-start gap-2">
          <Notice>{impactError}</Notice>
          <Button variant="outline" size="sm" disabled={impactPending} onClick={onRetryImpact}>
            Try again
          </Button>
        </div>
      ) : impact === null ? (
        <Skeleton role="status" aria-label="Loading who loses access" className="h-16" />
      ) : (
        <div className="flex min-h-0 flex-col gap-3">
          {impact.people.length > 0 && (
            <fieldset
              aria-label="People who read it now"
              className="flex max-h-[min(--spacing(93),45vh)] min-w-0 flex-col overflow-y-auto rounded-lg border border-border p-1"
            >
              {impact.people.map((person) => (
                <PersonOption
                  key={person.id}
                  name={person.name}
                  email={impactOf(person, kept.includes(person.id))}
                  state={kept.includes(person.id) ? "checked" : "unchecked"}
                  onToggle={() => toggle(person.id)}
                  disabled={submitting}
                />
              ))}
            </fieldset>
          )}
          <p className="text-13 leading-normal text-muted-foreground">
            {restrictSummary(impact.people.filter((person) => !kept.includes(person.id)).length)}
          </p>
          <p className="text-13 leading-normal text-muted-foreground">{agentsKnowing(impact.agents)}</p>
        </div>
      )}
    </FormDialog>
  );
}

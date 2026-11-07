import type { CollectionAudienceImpactResponse } from "@agora/contracts";
import { Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import { agentsKnowing, impactOf, restrictSummary } from "./collection-presentation.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  collectionName: string;
  /** Who reads it only while it is open, and the agents that know it; `null` while it is read. */
  impact: CollectionAudienceImpactResponse | null;
  /** Why the impact could not be read; Restrict waits for it. */
  impactError: string | null;
  impactPending: boolean;
  onRetryImpact: () => void;
  /** Restricts it; resolves with the message to show when it was not restricted, or `null`. */
  onRestrict: (keepUserIds: string[], removeUserIds: string[]) => Promise<string | null>;
};

/**
 * ADR-0104: restricting an open Collection, on Overlay / Dialog (Kind=Form, Size=Medium). Everyone who would lose
 * access is listed, with the Rooms they would be suspended in, and checked to keep reading; nothing is sent before
 * Restrict, and the server refuses if someone else would lose it.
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

  async function submit() {
    if (impact === null) return;
    setSubmitting(true);
    setSubmitError(null);
    const keep = impact.people.filter((person) => kept.includes(person.id)).map((person) => person.id);
    const remove = impact.people.filter((person) => !kept.includes(person.id)).map((person) => person.id);
    const failure = await onRestrict(keep, remove);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  const people = impact?.people ?? [];
  const losing = people.filter((person) => !kept.includes(person.id)).length;
  const agents = impact === null ? null : agentsKnowing(impact.agents);
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={`Restrict ${collectionName}?`}
      description="Only Owners, maintainers and people given access will read it. Check who keeps reading."
      submitLabel="Restrict"
      submittingText="Restricting…"
      onSubmit={() => void submit()}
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
          {people.length > 0 && (
            <ul
              aria-label="People who read it now"
              className="flex max-h-[min(--spacing(93),45vh)] flex-col overflow-y-auto rounded-lg border border-border p-1"
            >
              {people.map((person) => {
                const keeps = kept.includes(person.id);
                return (
                  <li key={person.id}>
                    <label className="flex min-h-13 w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
                      <input
                        type="checkbox"
                        checked={keeps}
                        disabled={submitting}
                        onChange={() => toggle(person.id)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm",
                          keeps ? "bg-primary text-primary-foreground" : "border border-input bg-background",
                        )}
                      >
                        {keeps && <Check className="size-3" />}
                      </span>
                      <Avatar kind="person" name={person.name} />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm leading-normal font-medium">{person.name}</span>
                        <span
                          className={cn(
                            "text-13 leading-normal wrap-anywhere",
                            keeps ? "text-muted-foreground" : "text-destructive",
                          )}
                        >
                          {impactOf(person, keeps)}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-13 leading-normal text-muted-foreground">{restrictSummary(losing)}</p>
          {agents !== null && <p className="text-13 leading-normal text-muted-foreground">{agents}</p>}
        </div>
      )}
    </FormDialog>
  );
}

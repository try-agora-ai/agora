import type { SpendPauseResponse } from "@agora/contracts";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, fetchSpendPause, releaseSpendPause } from "@/lib/api.ts";
import { readFailureText } from "@/lib/read-failure.ts";

type Pause = NonNullable<SpendPauseResponse["pause"]>;

const credits = (value: number) => value.toLocaleString("en-US");

/**
 * #1370 (ADR-0165): Manage → Billing, the band of Routines paused because the workspace spent a share of its pool
 * within an hour, with the one click that resumes them. Nothing shows while they are not paused. An Owner and a
 * Manager read it, and only an Owner (`canResume`) resumes them (#1378); the API answers 404 to anyone else.
 */
export function SpendPause({
  client,
  onSignedOut,
  canResume,
}: {
  client: ApiClient;
  onSignedOut: () => void;
  canResume: boolean;
}) {
  const [pause, setPause] = useState<Pause | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useReadRetry(
    useCallback((signal: AbortSignal) => fetchSpendPause(client, signal), [client]),
    (result) => {
      if (result.ok) setPause(result.value.pause);
      else if (result.failure === "unauthenticated") onSignedOut();
    },
  );
  if (pause === null) return null;

  const resume = async () => {
    setBusy(true);
    setFailure(null);
    const released = await releaseSpendPause(client);
    setBusy(false);
    if (released.ok) setPause(null);
    else if (released.failure === "unauthenticated") onSignedOut();
    else
      setFailure(
        released.failure === "refused" ? "Only an Owner resumes Routines." : readFailureText(released.failure),
      );
  };

  return (
    <section
      aria-label="Routines paused"
      className="flex flex-col gap-3 rounded-xl border border-destructive/40 px-4 py-3 sm:flex-row sm:items-center"
    >
      <p className="flex-1 text-13">
        Routines are paused: this workspace spent {credits(pause.spentCredits)} of its {credits(pause.poolCredits)}{" "}
        credits in an hour. Routines don't fire on their own until {canResume ? "you resume" : "an Owner resumes"} them;
        messages, calls and Run now still work.
      </p>
      {canResume && (
        <Button size="sm" disabled={busy} onClick={resume}>
          Resume Routines
        </Button>
      )}
      {failure !== null && (
        <p role="alert" className="text-13 text-destructive">
          {failure}
        </p>
      )}
    </section>
  );
}

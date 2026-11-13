import type { OnboardingResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { type ApiClient, dismissChecklist, fetchOnboarding } from "@/lib/api.ts";

/**
 * Launch pack (ADR-0117): the first run of the workspace, read from the server whenever `readKey` changes (Work's home
 * opening again), so the steps and the checklist follow what was done elsewhere. Only an Owner asks; anyone else, a
 * workspace from before it and a failed reading have nothing to show. `closed` is this visit only: the next one opens
 * the steps again where the server says they are.
 */
export function useOnboarding(client: ApiClient, enabled: boolean, readKey: string | null) {
  const [onboarding, setOnboarding] = useState<OnboardingResponse | null>(null);
  const [closed, setClosed] = useState(false);
  // "Create your team" from the checklist, after the steps were done or skipped.
  const [teamOpen, setTeamOpen] = useState(false);

  useEffect(() => {
    if (!enabled || readKey === null) return;
    const controller = new AbortController();
    void fetchOnboarding(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setOnboarding(result.ok ? result.value : null);
    });
    return () => controller.abort();
  }, [client, enabled, readKey]);

  const dismiss = useCallback(async () => {
    const result = await dismissChecklist(client);
    if (result.ok) setOnboarding(result.value);
  }, [client]);

  const step = teamOpen ? "team" : onboarding === null || onboarding.step === "done" || closed ? null : onboarding.step;
  return {
    onboarding,
    /** The step the dialog shows, or `null` when it is closed. */
    step,
    answered: (next: OnboardingResponse) => {
      setOnboarding(next);
      setTeamOpen(false);
    },
    close: () => {
      setClosed(true);
      setTeamOpen(false);
    },
    openTeam: () => setTeamOpen(true),
    dismiss,
  };
}

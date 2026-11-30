import type { OnboardingResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { type ApiClient, dismissChecklist, fetchOnboarding } from "@/lib/api.ts";

/**
 * Launch pack (ADR-0121): the first run of the workspace, read from the server whenever `readKey` changes (Work's home
 * opening again), so the steps and the checklist follow what was done elsewhere. Only an Owner asks; anyone else, a
 * workspace from before it and a failed reading have nothing to show. #1412 (ADR-0172): the steps have no close; each
 * is skipped instead.
 */
export function useOnboarding(
  client: ApiClient,
  enabled: boolean,
  readKey: string | null,
  opening: { path: string; search: string },
) {
  const [onboarding, setOnboarding] = useState<OnboardingResponse | null>(null);
  // "Create your team" from the checklist, after the steps were done or skipped.
  const [teamOpen, setTeamOpen] = useState(false);
  // #1412 (ADR-0172): how the checkout ended, as the API's return put it in the address; read once, then dropped from
  // the address so a reload does not tell it again.
  const [checkoutOutcome] = useState(() =>
    opening.path === "/" ? new URLSearchParams(opening.search).get("checkout") : null,
  );
  useEffect(() => {
    if (checkoutOutcome !== null) window.history.replaceState(null, "", "/");
  }, [checkoutOutcome]);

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

  const step = teamOpen ? "team" : onboarding === null || onboarding.step === "done" ? null : onboarding.step;
  return {
    onboarding,
    /** The step the first run's page shows, or `null` when Work shows. */
    step,
    checkoutOutcome,
    answered: (next: OnboardingResponse) => {
      setOnboarding(next);
      setTeamOpen(false);
    },
    close: () => setTeamOpen(false),
    openTeam: () => setTeamOpen(true),
    dismiss,
  };
}

import type { GovernanceResponse, MeResponse } from "@agora/contracts";
import { ShieldCheck, Users } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { LibraryHeading } from "@/components/agora/library-heading.tsx";
import { LibraryListContent } from "@/components/agora/library-list-content.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchGovernance, setAgentCreation } from "@/lib/api.ts";

type AgentCreation = GovernanceResponse["agentCreation"];

type Props = {
  client: ApiClient;
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const OPTIONS: Array<{ value: AgentCreation; label: string; description: string; icon: typeof Users }> = [
  {
    value: "everyone",
    label: "Everyone",
    description: "Every person in the workspace can create agents.",
    icon: Users,
  },
  {
    value: "owners",
    label: "Owners only",
    description: "Owners, and the members you allow with Allow creating agents in People.",
    icon: ShieldCheck,
  },
];

/**
 * #948: Manage → Governance, the workspace's rules an Owner sets, with "Who can create agents" (Dust's Admin →
 * Governance → Agents as reference). Only Owners reach it: Work decides by the session's role, and the API refuses the
 * rest. A choice is sent at once, and the page shows what the API answered.
 */
export function Governance({ client, workspace, failureText, onSignedOut, banner }: Props) {
  const [governance, setGovernance] = useState<GovernanceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: Work hands Governance one client for its whole life; no test swaps it.
    useCallback((signal: AbortSignal) => fetchGovernance(client, signal), [client]),
    (result) => {
      // The error shows only while nothing was read, so a read that succeeds needs not clear it.
      if (result.ok) setGovernance(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );

  async function choose(agentCreation: AgentCreation) {
    setSaving(true);
    setChangeError(null);
    const result = await setAgentCreation(client, agentCreation);
    setSaving(false);
    if (result.ok) setGovernance(result.value);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setChangeError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  return (
    // #433: the top, the side and the width of Library's pages, as People.
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-[max(--spacing(7),calc((100%-(--spacing(230)))/2))] pt-12 pb-8">
      <LibraryHeading title="Governance" description={`Rules for everyone in ${workspace.name}.`} />
      {banner}
      {governance === null ? (
        <LibraryListContent noun="governance" error={error} pending={reading.pending} onRetry={reading.retry} />
      ) : (
        <section aria-labelledby="governance-agents" className="flex flex-col gap-3">
          <h2 id="governance-agents" className="text-base leading-6 font-semibold">
            Agents
          </h2>
          {changeError !== null && <Notice>{changeError}</Notice>}
          <div role="radiogroup" aria-labelledby="agent-creation-label" className="flex flex-col gap-2">
            <p id="agent-creation-label" className="text-sm leading-5.5 font-medium">
              Who can create agents
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border p-4 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-disabled:cursor-default has-focus-visible:ring-2 has-focus-visible:ring-ring"
                >
                  <span className="flex items-center gap-2 text-sm leading-normal font-medium text-primary">
                    <input
                      type="radio"
                      name="agent-creation"
                      value={option.value}
                      checked={governance.agentCreation === option.value}
                      onChange={() => void choose(option.value)}
                      disabled={saving}
                      aria-describedby={`agent-creation-${option.value}`}
                      className="sr-only"
                    />
                    <option.icon aria-hidden className="size-4" />
                    {option.label}
                  </span>
                  <span id={`agent-creation-${option.value}`} className="text-xs leading-normal text-muted-foreground">
                    {option.description}
                  </span>
                </label>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

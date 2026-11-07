import type { GovernanceResponse, GroupListResponse, MeResponse } from "@agora/contracts";
import { type ReactNode, useCallback, useState } from "react";
import { type CreationChoice, CreationOptionField } from "@/components/agora/creation-option.tsx";
import { LibraryHeading } from "@/components/agora/library-heading.tsx";
import { LibraryListContent } from "@/components/agora/library-list-content.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchGovernance, fetchGroups, saveGovernance } from "@/lib/api.ts";

type Props = {
  client: ApiClient;
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type OptionKey = keyof GovernanceResponse;

const AGENT_DESCRIPTIONS = {
  everyone: "Every person in the workspace can create agents.",
  owners: "Owners, and the members you allow with Allow creating agents in People.",
  groups: "Owners, the members you allow in People, and the people of the groups you choose.",
};

const SKILL_DESCRIPTIONS = {
  everyone: "Every person in the workspace can create Skills.",
  owners: "Only Owners can create Skills.",
  groups: "Owners, and the people of the groups you choose.",
};

const choiceOf = (option: GovernanceResponse[OptionKey]): CreationChoice => ({
  rule: option.rule,
  groupIds: option.groups.map((group) => group.id),
});

/**
 * #948, #996: Manage → Governance, the workspace's rules an Owner sets: who can create agents and who can create
 * Skills (Dust's Admin → Governance as reference). Only Owners reach it: Work decides by the session's role, and the API
 * refuses the rest. A choice is sent at once with the other option as it is, and the page shows what the API answered.
 */
export function Governance({ client, workspace, failureText, onSignedOut, banner }: Props) {
  const [governance, setGovernance] = useState<GovernanceResponse | null>(null);
  const [groups, setGroups] = useState<GroupListResponse["groups"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: Work hands Governance one client for its whole life; no test swaps it.
    useCallback(
      async (signal: AbortSignal) => {
        const [rules, workspaceGroups] = await Promise.all([
          fetchGovernance(client, signal),
          fetchGroups(client, signal),
        ]);
        if (!rules.ok) return rules;
        if (!workspaceGroups.ok) return workspaceGroups;
        return { ok: true as const, value: { rules: rules.value, groups: workspaceGroups.value.groups } };
      },
      [client],
    ),
    (result) => {
      // The error shows only while nothing was read, so a read that succeeds needs not clear it.
      if (result.ok) {
        setGroups(result.value.groups);
        setGovernance(result.value.rules);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );

  async function choose(current: GovernanceResponse, key: OptionKey, choice: CreationChoice) {
    setSaving(true);
    setChangeError(null);
    const result = await saveGovernance(client, {
      agentCreation: choiceOf(current.agentCreation),
      skillCreation: choiceOf(current.skillCreation),
      [key]: choice,
    });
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
        <>
          {changeError !== null && <Notice>{changeError}</Notice>}
          <section aria-labelledby="governance-agents" className="flex flex-col gap-3">
            <h2 id="governance-agents" className="text-base leading-6 font-semibold">
              Agents
            </h2>
            <CreationOptionField
              name="agent-creation"
              label="Who can create agents"
              option={governance.agentCreation}
              descriptions={AGENT_DESCRIPTIONS}
              groups={groups}
              saving={saving}
              onChange={(choice) => void choose(governance, "agentCreation", choice)}
            />
          </section>
          <section aria-labelledby="governance-skills" className="flex flex-col gap-3">
            <h2 id="governance-skills" className="text-base leading-6 font-semibold">
              Skills
            </h2>
            <CreationOptionField
              name="skill-creation"
              label="Who can create Skills"
              option={governance.skillCreation}
              descriptions={SKILL_DESCRIPTIONS}
              groups={groups}
              saving={saving}
              onChange={(choice) => void choose(governance, "skillCreation", choice)}
            />
          </section>
        </>
      )}
    </div>
  );
}

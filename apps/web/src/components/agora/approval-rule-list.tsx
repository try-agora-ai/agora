import type { ApprovalRuleListResponse } from "@agora/contracts";
import { Zap } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchApprovalRules, revokeApprovalRule } from "@/lib/api.ts";
import { humanize } from "@/lib/approval-preview.ts";
import { formatDate } from "@/lib/date-format.ts";

type Rule = ApprovalRuleListResponse["rules"][number];
type Props = {
  client: ApiClient;
  /** Only this agent's rules; every agent's when absent (Manage → Governance). */
  agentId?: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

/** "In launch-plan", "In every Room", or "In a Room you can't see". */
function whereText(rule: Rule): string {
  if (rule.room === null) return "In every Room";
  return rule.room.name === null ? "In a Room you can't see" : `In ${rule.room.name}`;
}

/**
 * Launch pack (ADR-0119): Agents / Approval rules. The standing "Always allow" rules the person sees (theirs, or every
 * one for an Owner), each with what it lets the agent do, where, who made it and when, and "Revoke".
 */
export function ApprovalRuleList({ client, agentId, failureText, onSignedOut }: Props) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchApprovalRules(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) {
        setRules(result.value.rules);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );

  async function revoke(rule: Rule) {
    setRevoking(rule.id);
    setError(null);
    const result = await revokeApprovalRule(client, rule.id);
    setRevoking(null);
    if (result.ok || (result.failure === "refused" && result.code === "not_found")) {
      setRules((current) => current?.filter((each) => each.id !== rule.id) ?? null);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  return (
    <section aria-labelledby="approval-rules" className="flex flex-col gap-2">
      <h2 id="approval-rules" className="text-sm leading-normal font-semibold">
        Always allowed actions
      </h2>
      <p className="text-13 leading-5 text-muted-foreground">
        Actions approved with "Always allow" run without asking the Room. Revoke one to ask again next time.
      </p>
      {error !== null && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-13 leading-5 text-destructive">
            {error}
          </p>
          {rules === null && (
            <Button variant="link" disabled={reading.pending} onClick={() => void reading.retry()}>
              Try again
            </Button>
          )}
        </div>
      )}
      {rules !== null &&
        (rules.length === 0 ? (
          <p className="text-13 leading-5 text-muted-foreground">No action is always allowed.</p>
        ) : (
          <ul aria-label="Always allowed actions" className="flex flex-col rounded-lg border border-border p-1">
            {rules.map((rule) => (
              <li
                key={rule.id}
                aria-label={`${rule.tool.name} ${rule.operation}`}
                className="flex items-center gap-3 px-3 py-2"
              >
                <Zap aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm leading-normal wrap-anywhere">
                    {agentId === undefined && `${rule.agent.name} · `}
                    {rule.tool.name} · {humanize(rule.operation)}
                  </span>
                  <span className="text-xs leading-normal text-muted-foreground">
                    {`${whereText(rule)} · by ${rule.createdBy.name ?? "a former member"} on ${formatDate(new Date(rule.createdAt))}`}
                  </span>
                </div>
                {rule.canRevoke && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={revoking !== null}
                    aria-busy={revoking === rule.id}
                    onClick={() => void revoke(rule)}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

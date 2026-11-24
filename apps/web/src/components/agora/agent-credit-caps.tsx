import type { AgentCreditCapsResponse } from "@agora/contracts";
import { useCallback, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, fetchAgentCreditCaps, saveAgentCreditCap } from "@/lib/api.ts";
import { readFailureText } from "@/lib/read-failure.ts";

type AgentCaps = AgentCreditCapsResponse["agents"][number];
type Mode = "hard" | "warn";

const credits = (value: number) => `${value.toLocaleString("en-US")} ${value === 1 ? "credit" : "credits"}`;

/** A cap typed in the field: empty is no cap; anything but a whole number of credits above zero is not one. */
function capOf(text: string): number | null | "invalid" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const value = Number(trimmed);
  return value > 0 ? value : "invalid";
}

/**
 * #1369 (ADR-0164): Manage → Billing, each agent's credit caps, per day (UTC) and per cycle of the plan, with what it
 * spent. `hard` stops the agent's new requests once a cap is reached; `warn` only records it. Only an Owner reads and
 * sets them; the API answers 404 to anyone else.
 */
export function AgentCreditCaps({ client, onSignedOut }: { client: ApiClient; onSignedOut: () => void }) {
  const headingId = useId();
  const [agents, setAgents] = useState<AgentCaps[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgentCreditCaps(client, signal), [client]),
    (result) => {
      if (result.ok) setAgents(result.value.agents);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setFailure(readFailureText(result.failure));
    },
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-xl border border-border p-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-sm font-medium">
          Agent usage limits
        </h2>
        <p className="text-13 text-muted-foreground">
          Limit the credits each agent spends in a day or in this cycle. Leave a field empty for no limit.
        </p>
      </div>
      {failure !== null && (
        <p role="alert" className="text-13 text-destructive">
          {failure}
        </p>
      )}
      {agents !== null && agents.length === 0 && (
        <p className="text-13 text-muted-foreground">This workspace has no agents yet.</p>
      )}
      {agents !== null && agents.length > 0 && (
        <ul aria-label="Agents" className="flex flex-col gap-3">
          {agents.map((agent) => (
            <AgentCapRow key={agent.agentId} agent={agent} client={client} onSignedOut={onSignedOut} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AgentCapRow({ agent, client, onSignedOut }: { agent: AgentCaps; client: ApiClient; onSignedOut: () => void }) {
  const id = useId();
  const [daily, setDaily] = useState(agent.cap?.dailyCredits?.toString() ?? "");
  const [cycle, setCycle] = useState(agent.cap?.cycleCredits?.toString() ?? "");
  const [mode, setMode] = useState<Mode>(agent.cap?.mode ?? "hard");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const save = async () => {
    const dailyCredits = capOf(daily);
    const cycleCredits = capOf(cycle);
    if (dailyCredits === "invalid" || cycleCredits === "invalid") {
      setMessage({ text: "A usage limit is a whole number of credits above zero.", error: true });
      return;
    }
    setBusy(true);
    setMessage(null);
    const saved = await saveAgentCreditCap(client, agent.agentId, { mode, dailyCredits, cycleCredits });
    setBusy(false);
    if (saved.ok) {
      setMessage({ text: "Saved.", error: false });
      return;
    }
    if (saved.failure === "unauthenticated") {
      onSignedOut();
      return;
    }
    setMessage({
      text:
        saved.failure === "refused" ? "This agent is no longer here. Reload the page." : readFailureText(saved.failure),
      error: true,
    });
  };

  return (
    <li aria-label={agent.name} className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{agent.name}</span>
        <span className="text-13 text-muted-foreground">
          Spent {credits(agent.spentTodayCredits)} today, {credits(agent.spentInCycleCredits)} this cycle
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-daily`}>Daily usage limit</Label>
          <Input
            id={`${id}-daily`}
            inputMode="numeric"
            placeholder="No limit"
            value={daily}
            onChange={(event) => setDaily(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-cycle`}>Cycle usage limit</Label>
          <Input
            id={`${id}-cycle`}
            inputMode="numeric"
            placeholder="No limit"
            value={cycle}
            onChange={(event) => setCycle(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-mode`}>When reached</Label>
          <select
            id={`${id}-mode`}
            className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
            value={mode}
            onChange={(event) => setMode(event.target.value === "warn" ? "warn" : "hard")}
          >
            <option value="hard">Stop new requests</option>
            <option value="warn">Only record it</option>
          </select>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={busy} onClick={save}>
          Save
        </Button>
        {message !== null && (
          <p
            role={message.error ? "alert" : "status"}
            className={message.error ? "text-13 text-destructive" : "text-13"}
          >
            {message.text}
          </p>
        )}
      </div>
    </li>
  );
}

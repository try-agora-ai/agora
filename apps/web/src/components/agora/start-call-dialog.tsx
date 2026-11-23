import { StartCallBody } from "@agora/contracts";
import { Check } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The Room's agents that may join: archived ones are left out by the caller. */
  agents: Array<{ agentId: string; name: string }>;
  /** Resolves with the message to show when the call did not start, or `null` when it did. */
  onSubmit: (agentIds: string[]) => Promise<string | null>;
};

// StartCallBody.agentIds takes 1 to 3 agents; Zod 4 does not expose the bound, and submit checks with the schema itself.
const MAX_AGENTS = 3;

/**
 * #1215 (ADR-0138): "Start call", a call inside the Room itself, with the Room's agents that join it. No meeting link:
 * the call's audio channel is opened by the API.
 */
export function StartCallDialog({ open, onClose, agents, onSubmit }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const [agentsProblem, setAgentsProblem] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const full = picked.length >= MAX_AGENTS;

  function close() {
    setPicked([]);
    setAgentsProblem(null);
    setSubmitError(null);
    onClose();
  }

  function toggle(agentId: string) {
    setAgentsProblem(null);
    setPicked((current) =>
      current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId],
    );
  }

  async function submit() {
    const agentsOk = StartCallBody.shape.agentIds.safeParse(picked).success;
    setAgentsProblem(agentsOk ? null : "Choose at least one agent.");
    if (!agentsOk) return;
    setSubmitting(true);
    setSubmitError(null);
    const failure = await onSubmit(picked);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Start call"
      description="Agents join the call, listen and answer aloud when they have something to add."
      submitLabel="Start call"
      submittingText="Starting the call…"
      onSubmit={() => void submit()}
      submitting={submitting}
      dirty={picked.length > 0}
      submitError={submitError}
    >
      <div className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-13 leading-5">Agents (up to {MAX_AGENTS})</legend>
          {agents.length === 0 ? (
            <p className="text-13 leading-5 text-muted-foreground">This Room has no agents to bring.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {agents.map((agent) => {
                const checked = picked.includes(agent.agentId);
                const disabled = submitting || (full && !checked);
                return (
                  <li key={agent.agentId}>
                    <label
                      className={cn(
                        "flex h-10 w-full items-center gap-3 rounded-md px-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                        disabled ? "cursor-default opacity-50" : "cursor-pointer hover:bg-muted",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggle(agent.agentId)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm",
                          checked ? "bg-primary text-primary-foreground" : "border border-input bg-background",
                        )}
                      >
                        {checked && <Check className="size-3" />}
                      </span>
                      <span className="truncate text-sm leading-normal">{agent.name}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {agentsProblem !== null && (
            <p role="alert" className="text-xs leading-normal text-destructive">
              {agentsProblem}
            </p>
          )}
        </fieldset>
        <Notice variant="info" label="About calls">
          The call happens here in the Room: the Room's active members can join it, voice only.
        </Notice>
      </div>
    </FormDialog>
  );
}

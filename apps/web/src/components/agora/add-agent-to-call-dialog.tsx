import { StartCallBody } from "@agora/contracts";
import { Check } from "lucide-react";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The Room's agents that may join: archived ones are left out by the caller. */
  agents: Array<{ agentId: string; name: string }>;
  /** Resolves with the message to show when the call did not start, or `null` when it did. */
  onSubmit: (meetingUrl: string, agentIds: string[]) => Promise<string | null>;
};

// StartCallBody.agentIds takes 1 to 3 agents; Zod 4 does not expose the bound, and submit checks with the schema itself.
const MAX_AGENTS = 3;
const MEETING_EXAMPLE = "https://meet.google.com/abc-defg-hij";

/**
 * #1043: "Add agent to call". The Google Meet link and the Room's agents that join it, one meeting bot each; the link is
 * checked with the contract's rule before anything is sent.
 */
export function AddAgentToCallDialog({ open, onClose, agents, onSubmit }: Props) {
  const [meetingUrl, setMeetingUrl] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [agentsProblem, setAgentsProblem] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const full = picked.length >= MAX_AGENTS;

  function close() {
    setMeetingUrl("");
    setPicked([]);
    setLinkProblem(null);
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
    const url = meetingUrl.trim();
    const linkOk = StartCallBody.shape.meetingUrl.safeParse(url).success;
    const agentsOk = StartCallBody.shape.agentIds.safeParse(picked).success;
    setLinkProblem(linkOk ? null : `Enter a Google Meet link, like ${MEETING_EXAMPLE}.`);
    setAgentsProblem(agentsOk ? null : "Choose at least one agent.");
    if (!linkOk || !agentsOk) return;
    setSubmitting(true);
    setSubmitError(null);
    const failure = await onSubmit(url, picked);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Add agent to call"
      description="Agents join the Google Meet call, listen and answer aloud when they have something to add."
      submitLabel="Add to call"
      submittingText="Sending the agents to the call…"
      onSubmit={() => void submit()}
      submitting={submitting}
      dirty={meetingUrl !== "" || picked.length > 0}
      submitError={submitError}
    >
      <div className="flex flex-col gap-5">
        <Field className="gap-2">
          <FieldLabel htmlFor="call-meeting-url" className="text-13 leading-5 font-normal">
            Google Meet link
          </FieldLabel>
          <Input
            id="call-meeting-url"
            value={meetingUrl}
            onChange={(event) => {
              setMeetingUrl(event.target.value);
              setLinkProblem(null);
            }}
            placeholder={MEETING_EXAMPLE}
            aria-invalid={linkProblem !== null}
            aria-describedby="call-meeting-url-hint"
            readOnly={submitting}
            autoComplete="off"
            inputMode="url"
            className="h-auto px-3 py-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
          />
          {linkProblem !== null && (
            <FieldDescription
              id="call-meeting-url-hint"
              role="alert"
              className="text-xs leading-normal text-destructive"
            >
              {linkProblem}
            </FieldDescription>
          )}
        </Field>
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
          Everyone in the meeting will hear the agents, and what is said in the call is transcribed into this Room.
        </Notice>
      </div>
    </FormDialog>
  );
}

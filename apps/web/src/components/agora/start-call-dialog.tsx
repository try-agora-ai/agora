import { meetingPlatformOf, StartCallBody } from "@agora/contracts";
import { Check } from "lucide-react";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MEETING_PLATFORM_NAME } from "@/lib/meeting-platform.ts";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The Room's agents that may join: archived ones are left out by the caller. */
  agents: Array<{ agentId: string; name: string }>;
  /**
   * Resolves with the message to show when the call did not start, or `null` when it did. `meetingUrl` only for a call
   * in an external meeting.
   */
  onSubmit: (agentIds: string[], meetingUrl?: string) => Promise<string | null>;
  /**
   * #1244 (ADR-0143): where the call happens: inside the Room (the default), or in an external meeting of Google Meet,
   * Zoom or Teams whose link the person pastes ("Bring agent to meeting").
   */
  place?: "room" | "meeting";
  /** #1244: the agents picked when it opens: those of the call the meeting refused, to bring them again. */
  initialAgentIds?: string[] | undefined;
};

const MEETING_LINK_HINT = "A Google Meet, Zoom or Microsoft Teams meeting link.";

// StartCallBody.agentIds takes 1 to 3 agents; Zod 4 does not expose the bound, and submit checks with the schema itself.
const MAX_AGENTS = 3;

/**
 * #1215 (ADR-0138): "Start call", a call inside the Room itself, with the Room's agents that join it. No meeting link:
 * the call's audio channel is opened by the API. #1244 (ADR-0143): the same dialog brings the agents to an external
 * meeting, with its link, recognized by its platform.
 */
export function StartCallDialog({ open, onClose, agents, onSubmit, place = "room", initialAgentIds = [] }: Props) {
  const meeting = place === "meeting";
  const [picked, setPicked] = useState<string[]>(() =>
    initialAgentIds.filter((agentId) => agents.some((agent) => agent.agentId === agentId)),
  );
  const [link, setLink] = useState("");
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [agentsProblem, setAgentsProblem] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const full = picked.length >= MAX_AGENTS;

  const platform = meetingPlatformOf(link.trim());

  function close() {
    setPicked([]);
    setLink("");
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
    const agentsOk = StartCallBody.shape.agentIds.safeParse(picked).success;
    setAgentsProblem(agentsOk ? null : "Choose at least one agent.");
    // The same rule the API applies (`meetingPlatformOf`), so a link it refuses never leaves the dialog.
    const linkOk = !meeting || platform !== null;
    setLinkProblem(
      linkOk
        ? null
        : link.trim() === ""
          ? "Paste the meeting link."
          : "This is not a meeting link the agents can join. Paste a Google Meet, Zoom or Microsoft Teams meeting link.",
    );
    if (!agentsOk || !linkOk) return;
    setSubmitting(true);
    setSubmitError(null);
    const failure = meeting ? await onSubmit(picked, link.trim()) : await onSubmit(picked);
    setSubmitting(false);
    if (failure === null) close();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title={meeting ? "Bring agent to meeting" : "Start call"}
      description={
        meeting
          ? "The agents ask to join the meeting under their own names, listen and answer aloud there; what is said comes to the Room."
          : "Agents join the call, listen and answer aloud when they have something to add."
      }
      submitLabel={meeting ? "Bring to meeting" : "Start call"}
      submittingText={meeting ? "Sending the agents to the meeting…" : "Starting the call…"}
      onSubmit={() => void submit()}
      submitting={submitting}
      dirty={picked.length > 0 || link !== ""}
      submitError={submitError}
    >
      <div className="flex flex-col gap-5">
        {meeting && (
          <Field className="gap-2">
            <FieldLabel htmlFor="meeting-link" className="text-13 leading-5 font-normal">
              Meeting link
            </FieldLabel>
            <Input
              id="meeting-link"
              type="url"
              inputMode="url"
              value={link}
              onChange={(event) => {
                setLink(event.target.value);
                setLinkProblem(null);
              }}
              placeholder="https://meet.google.com/abc-defg-hij"
              aria-invalid={linkProblem !== null}
              aria-describedby="meeting-link-hint"
              readOnly={submitting}
              autoComplete="off"
              className="h-auto px-3 py-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
            />
            <FieldDescription
              id="meeting-link-hint"
              role={linkProblem === null ? undefined : "alert"}
              className={cn("text-xs leading-normal", linkProblem !== null && "text-destructive")}
            >
              {linkProblem ?? (platform === null ? MEETING_LINK_HINT : `${MEETING_PLATFORM_NAME[platform]} meeting.`)}
            </FieldDescription>
          </Field>
        )}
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
          {meeting
            ? "The meeting's host admits the agents, shown under their own names as AI agents. What is said in the meeting is transcribed to this Room."
            : "The call happens here in the Room: the Room's active members can join it, voice only."}
        </Notice>
      </div>
    </FormDialog>
  );
}

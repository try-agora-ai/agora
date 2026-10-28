import type { AgentResponse } from "@agora/contracts";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { FormDialog } from "./form-dialog.tsx";
import { MentionOption } from "./mention-option.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  roomName: string;
  /** The active agents of the catalog not in the Room, or the message to show when they could not be read. */
  loadCandidates: (signal: AbortSignal) => Promise<AgentResponse[] | string>;
  /** Adds one agent; resolves with the message to show when it was not added, or `null`. */
  onAdd: (agentId: string) => Promise<string | null>;
};

const labelOf = (count: number) => {
  if (count === 0) return "Add agents";
  return count === 1 ? "Add 1 agent" : `Add ${count} agents`;
};

/**
 * pen.dev: Room / Add agent (#17), on Overlay / Dialog (Kind=Form, Size=Medium): search, then the catalog's active
 * agents outside the Room as Agents / Mention option, with the description as the secondary line and a check when
 * chosen.
 */
export function AddAgentDialog({ open, onClose, roomName, loadCandidates, onAdd }: Props) {
  const [agents, setAgents] = useState<AgentResponse[] | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let current = true;
    setAgents(null);
    void loadCandidates(controller.signal).then((loaded) => {
      if (!current) return;
      if (typeof loaded === "string") setSubmitError(loaded);
      else setAgents(loaded);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [open, loadCandidates]);

  function close() {
    setQuery("");
    setChosen([]);
    setSubmitError(null);
    onClose();
  }

  function toggle(agentId: string) {
    setChosen((current) =>
      current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId],
    );
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    // One at a time, in the order chosen: whichever was added leaves the selection, so trying again sends the rest.
    for (const agentId of chosen) {
      const failure = await onAdd(agentId);
      if (failure !== null) {
        setSubmitting(false);
        setSubmitError(failure);
        return;
      }
      setChosen((current) => current.filter((id) => id !== agentId));
    }
    setSubmitting(false);
    close();
  }

  const needle = query.trim().toLowerCase();
  const shown = (agents ?? []).filter((agent) => agent.name.toLowerCase().includes(needle));

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Add agent"
      description={`Add agents of the workspace to ${roomName}.`}
      submitLabel={labelOf(chosen.length)}
      submittingText="Adding…"
      onSubmit={submit}
      submitting={submitting}
      submitDisabled={chosen.length === 0}
      dirty={query !== "" || chosen.length > 0}
      submitError={submitError}
      size="medium"
    >
      <div className="flex min-h-0 flex-col gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor="add-agent-search" className="text-13 leading-5 font-normal">
            Search
          </FieldLabel>
          <Input
            id="add-agent-search"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search agents by name"
            aria-describedby="add-agent-hint"
            autoComplete="off"
            className="h-auto px-3 py-3 text-sm leading-normal md:text-sm"
          />
          <FieldDescription id="add-agent-hint" className="text-xs leading-normal">
            Only admins can add agents. An agent acts only when someone in the Room mentions it.
          </FieldDescription>
        </Field>
        <div className="flex max-h-[min(344px,40vh)] flex-col gap-2 overflow-y-auto">
          <p className="text-xs leading-normal font-medium text-muted-foreground">AGENTS IN THE WORKSPACE</p>
          {agents !== null && shown.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {agents.length === 0
                ? "Every active agent of the workspace is already in this Room."
                : "No agent matches the search."}
            </p>
          )}
          {shown.map((agent) => {
            const selected = chosen.includes(agent.id);
            return (
              <label
                key={agent.id}
                className="flex h-13 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => toggle(agent.id)}
                  disabled={submitting}
                  aria-label={agent.name}
                  className="sr-only"
                />
                <MentionOption
                  kind="agent"
                  state="default"
                  name={agent.name}
                  detail={agent.description || agent.model.name}
                />
                <span className="flex size-5 shrink-0 items-center justify-center text-primary" aria-hidden>
                  {selected && <Check className="size-5" />}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    </FormDialog>
  );
}

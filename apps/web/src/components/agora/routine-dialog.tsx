import type { CreateRoutineBody, RoutineResponse } from "@agora/contracts";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  type ApiFailure,
  createRoutine,
  editRoutine,
  fetchRoom,
  fetchRooms,
  type Refused,
} from "@/lib/api.ts";
import { cronOf, type Frequency, localTimeZone, type Schedule, scheduleOf, WEEKDAYS } from "@/lib/routine-schedule.ts";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

type Template = {
  id: "standup" | "weekly" | "webhook" | "custom";
  label: string;
  name: string;
  instructions: string;
  trigger: "schedule" | "webhook";
  schedule: Pick<Schedule, "frequency" | "time" | "weekday">;
};

const ROUTINE_TEMPLATES: Template[] = [
  {
    id: "standup",
    label: "Daily standup summary",
    name: "Daily standup summary",
    instructions:
      "Summarize this Room's conversation from the last 24 hours: the decisions made, what moved forward and the open questions that still need an answer. Keep it short and list the open questions at the end.",
    trigger: "schedule",
    schedule: { frequency: "weekdays", time: "09:00", weekday: 1 },
  },
  {
    id: "weekly",
    label: "Weekly report",
    name: "Weekly report",
    instructions:
      "Write a report of this Room's last 7 days: what was done, what is in progress, the risks and blockers, and what comes next.",
    trigger: "schedule",
    schedule: { frequency: "weekly", time: "09:00", weekday: 1 },
  },
  {
    id: "webhook",
    label: "Monitor webhook",
    name: "Monitor webhook",
    instructions:
      "Analyze the payload this webhook received. Summarize what happened and flag anything that needs attention, saying why and who should look at it.",
    trigger: "webhook",
    schedule: { frequency: "daily", time: "09:00", weekday: 1 },
  },
  {
    id: "custom",
    label: "Custom",
    name: "",
    instructions: "",
    trigger: "schedule",
    schedule: { frequency: "daily", time: "09:00", weekday: 1 },
  },
];

const FREQUENCIES: Array<{ value: Frequency; name: string }> = [
  { value: "daily", name: "Every day" },
  { value: "weekdays", name: "Weekdays" },
  { value: "weekly", name: "Weekly" },
  { value: "custom", name: "Custom cron" },
];

type Option = { id: string; name: string };

type Props = {
  open: boolean;
  /** `routine` edits it: only its name, instructions and schedule change. Without it, a new Routine. */
  routine: RoutineResponse | null;
  /** A new Routine starts on this agent when it is in the Room chosen. */
  agentId?: string | null;
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  /** The Routine saved and, for a new webhook one, its secret path, shown once. */
  onSaved: (routine: RoutineResponse, webhookPath: string | null) => void;
};

/** The message of a refusal; the API writes a field's errors as `field: message`. */
export function refusalText(refused: Refused): string {
  if (refused.code === "routine_target_unavailable") {
    return "This agent can't be asked in this Room. Choose an agent of the Room that you can mention there.";
  }
  if (refused.code === "routine_paused") return "This Routine is paused. Resume it first.";
  return refused.message.replace(/^\w+: /, "");
}

const SELECT =
  "h-10 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-13 leading-5 font-normal">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** ADR-0123: New routine, from a template, or Edit routine. */
export function RoutineDialog({ open, routine, agentId, client, failureText, onSignedOut, onClose, onSaved }: Props) {
  const id = useId();
  const editing = routine !== null;
  const [template, setTemplate] = useState<Template["id"]>("custom");
  const [name, setName] = useState(routine?.name ?? "");
  const [instructions, setInstructions] = useState(routine?.instructions ?? "");
  const [trigger, setTrigger] = useState<"schedule" | "webhook">(routine?.trigger.type ?? "schedule");
  const [schedule, setSchedule] = useState<Schedule>(() =>
    routine?.trigger.type === "schedule"
      ? scheduleOf(routine.trigger.cron)
      : { frequency: "daily", time: "09:00", weekday: 1, cron: "" },
  );
  const [timezone, setTimezone] = useState(
    routine?.trigger.type === "schedule" ? routine.trigger.timezone : localTimeZone(),
  );
  const [rooms, setRooms] = useState<Option[] | null>(null);
  const [roomId, setRoomId] = useState("");
  const [agents, setAgents] = useState<Option[] | null>(null);
  const [chosenAgent, setChosenAgent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || editing) return;
    const controller = new AbortController();
    void fetchRooms(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setRooms(result.value.rooms.filter((room) => room.access === "member"));
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    });
    return () => controller.abort();
  }, [open, editing, client, failureText, onSignedOut]);

  useEffect(() => {
    setAgents(null);
    setChosenAgent("");
    if (roomId === "") return;
    const controller = new AbortController();
    void fetchRoom(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        const inRoom = result.value.agents
          .filter((agent) => !agent.archived)
          .map((agent) => ({ id: agent.agentId, name: agent.name }));
        setAgents(inRoom);
        if (agentId && inRoom.some((agent) => agent.id === agentId)) setChosenAgent(agentId);
        else if (inRoom.length === 1 && inRoom[0]) setChosenAgent(inRoom[0].id);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "not_found") setAgents([]);
      else setError(failureText(result.failure));
    });
    return () => controller.abort();
  }, [roomId, agentId, client, failureText, onSignedOut]);

  function applyTemplate(next: Template) {
    setTemplate(next.id);
    setName(next.name);
    setInstructions(next.instructions);
    setTrigger(next.trigger);
    setSchedule({ ...next.schedule, cron: "" });
    setError(null);
  }

  const cron = cronOf(schedule);
  const ready =
    name.trim() !== "" &&
    instructions.trim() !== "" &&
    (editing || (roomId !== "" && chosenAgent !== "")) &&
    (trigger === "webhook" || (cron !== "" && timezone.trim() !== ""));

  async function submit() {
    if (!ready) return;
    setSubmitting(true);
    setError(null);
    const scheduled = { cron, timezone: timezone.trim() };
    let saved: { routine: RoutineResponse; webhookPath: string | null } | null = null;
    if (routine) {
      const result = await editRoutine(client, routine.id, {
        name: name.trim(),
        instructions: instructions.trim(),
        ...(routine.trigger.type === "schedule" && { schedule: scheduled }),
      });
      if (result.ok) saved = { routine: result.value, webhookPath: null };
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(result.failure === "refused" ? refusalText(result) : failureText(result.failure));
    } else {
      const body: CreateRoutineBody = {
        name: name.trim(),
        agentId: chosenAgent,
        roomId,
        instructions: instructions.trim(),
        trigger: trigger === "webhook" ? { type: "webhook" } : { type: "schedule", ...scheduled },
      };
      const result = await createRoutine(client, body);
      if (result.ok) saved = result.value;
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(result.failure === "refused" ? refusalText(result) : failureText(result.failure));
    }
    setSubmitting(false);
    if (saved) onSaved(saved.routine, saved.webhookPath);
  }

  const scheduleFields = trigger === "schedule" && (
    <div className="grid grid-cols-2 gap-3">
      <Field id={`${id}-frequency`} label="Repeat">
        <select
          id={`${id}-frequency`}
          className={SELECT}
          value={schedule.frequency}
          disabled={submitting}
          onChange={(event) => {
            const frequency = FREQUENCIES.find((option) => option.value === event.target.value)?.value ?? "daily";
            setSchedule((now) => ({ ...now, frequency, cron: frequency === "custom" ? cronOf(now) : now.cron }));
          }}
        >
          {FREQUENCIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.name}
            </option>
          ))}
        </select>
      </Field>
      {schedule.frequency === "custom" ? (
        <Field id={`${id}-cron`} label="Cron expression">
          <Input
            id={`${id}-cron`}
            value={schedule.cron}
            disabled={submitting}
            placeholder="0 9 * * 1-5"
            onChange={(event) => setSchedule((now) => ({ ...now, cron: event.target.value }))}
          />
        </Field>
      ) : (
        <Field id={`${id}-time`} label="Time">
          <Input
            id={`${id}-time`}
            type="time"
            value={schedule.time}
            disabled={submitting}
            onChange={(event) => setSchedule((now) => ({ ...now, time: event.target.value }))}
          />
        </Field>
      )}
      {schedule.frequency === "weekly" && (
        <Field id={`${id}-weekday`} label="Day">
          <select
            id={`${id}-weekday`}
            className={SELECT}
            value={schedule.weekday}
            disabled={submitting}
            onChange={(event) => setSchedule((now) => ({ ...now, weekday: Number(event.target.value) }))}
          >
            {WEEKDAYS.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field id={`${id}-timezone`} label="Time zone">
        <Input
          id={`${id}-timezone`}
          value={timezone}
          disabled={submitting}
          onChange={(event) => setTimezone(event.target.value)}
        />
      </Field>
    </div>
  );

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={editing ? "Edit routine" : "New routine"}
      description={
        editing
          ? "Change what the agent is asked and when."
          : "Ask an agent in a Room on a schedule or when a webhook is called. The request goes out in your name."
      }
      submitLabel={editing ? "Save" : "Create routine"}
      submittingText={editing ? "Saving…" : "Creating…"}
      onSubmit={() => void submit()}
      submitting={submitting}
      submitDisabled={!ready}
      dirty={name !== "" || instructions !== ""}
      submitError={error}
      size="medium"
    >
      <div className="flex flex-col gap-4 px-0.5 pb-1">
        {!editing && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-13 leading-5">Start from a template</legend>
            <div className="flex flex-wrap gap-2">
              {ROUTINE_TEMPLATES.map((each) => (
                <Button
                  key={each.id}
                  type="button"
                  size="sm"
                  variant={template === each.id ? "secondary" : "outline"}
                  aria-pressed={template === each.id}
                  disabled={submitting}
                  onClick={() => applyTemplate(each)}
                >
                  {each.label}
                </Button>
              ))}
            </div>
          </fieldset>
        )}
        <Field id={`${id}-name`} label="Name">
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={80}
            disabled={submitting}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {!editing && (
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${id}-room`} label="Room">
              <select
                id={`${id}-room`}
                className={cn(SELECT, roomId === "" && "text-muted-foreground")}
                value={roomId}
                disabled={submitting || rooms === null}
                onChange={(event) => setRoomId(event.target.value)}
              >
                <option value="" disabled>
                  {rooms === null ? "Loading Rooms…" : rooms.length === 0 ? "No Rooms yet" : "Choose a Room"}
                </option>
                {rooms?.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field id={`${id}-agent`} label="Agent">
              <select
                id={`${id}-agent`}
                className={cn(SELECT, chosenAgent === "" && "text-muted-foreground")}
                value={chosenAgent}
                disabled={submitting || agents === null || agents.length === 0}
                onChange={(event) => setChosenAgent(event.target.value)}
              >
                <option value="" disabled>
                  {roomId === ""
                    ? "Choose a Room first"
                    : agents === null
                      ? "Loading agents…"
                      : agents.length === 0
                        ? "No agents in this Room"
                        : "Choose an agent"}
                </option>
                {agents?.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <Field id={`${id}-instructions`} label="Instructions">
          <Textarea
            id={`${id}-instructions`}
            value={instructions}
            rows={5}
            maxLength={4000}
            disabled={submitting}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </Field>
        {!editing && (
          <Field id={`${id}-trigger`} label="Trigger">
            <select
              id={`${id}-trigger`}
              className={SELECT}
              value={trigger}
              disabled={submitting}
              onChange={(event) => setTrigger(event.target.value === "webhook" ? "webhook" : "schedule")}
            >
              <option value="schedule">Schedule</option>
              <option value="webhook">Webhook</option>
            </select>
          </Field>
        )}
        {scheduleFields}
        {trigger === "webhook" && !editing && (
          <p className="text-13 leading-5 text-muted-foreground">
            You'll get a secret URL after creating it. Each call to it asks the agent with the request's body.
          </p>
        )}
      </div>
    </FormDialog>
  );
}

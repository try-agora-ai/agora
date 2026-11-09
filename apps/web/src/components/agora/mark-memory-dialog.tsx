import { MEMORY_STATEMENT_MAX, type MemoryKind } from "@agora/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type MarkMemoryInput, type MemoryChangeResult, memoryFailureText } from "@/lib/room-memory.ts";
import { FormDialog } from "./form-dialog.tsx";

/** #988: the four kinds of item, as the dialog and the panel name them. */
const KIND_LABELS: Record<MemoryKind, string> = {
  decision: "Decision",
  commitment: "Commitment",
  fact: "Fact",
  open_question: "Open question",
};

type Similar = { memoryId: string; statement: string };

type Props = {
  /** The message marked; `null` while the dialog is closed. */
  message: { seq: number; text: string } | null;
  /** The active members of the Room, who may take on a commitment. */
  members: Array<{ userId: string; name: string }>;
  onMark: (input: Omit<MarkMemoryInput, "eventId">) => Promise<MemoryChangeResult>;
  onClose: () => void;
};

/** The words a refusal of the API reads as, by its code; the API's own message otherwise. */
function refusalText(code: string, message: string): string {
  if (code === "duplicate") return "This is already in Room memory.";
  if (code === "memory_full") return "Room memory has 150 items. Forget or replace one first.";
  return message;
}

/**
 * #988 (ADR-0110): "Mark as decision" on a message, a short form already filled with its text (cut to 280), the kind
 * and, for a commitment, who takes it on and by when. Whoever marks it confirms it. An item alike is offered as
 * "Replace it?" instead of a second one.
 */
export function MarkMemoryDialog({ message, members, onMark, onClose }: Props) {
  return message === null ? null : (
    <MarkMemoryForm key={message.seq} message={message} members={members} onMark={onMark} onClose={onClose} />
  );
}

function MarkMemoryForm({ message, members, onMark, onClose }: Props & { message: { seq: number; text: string } }) {
  const initial = message.text.trim().replace(/\s+/g, " ").slice(0, MEMORY_STATEMENT_MAX);
  const [kind, setKind] = useState<MemoryKind>("decision");
  const [statement, setStatement] = useState(initial);
  const [assignee, setAssignee] = useState("");
  const [due, setDue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [similar, setSimilar] = useState<Similar[]>([]);

  async function submit(choice: { supersedesId?: string; keepSimilar?: boolean } = {}) {
    setSubmitting(true);
    setError(null);
    const commitment = kind === "commitment";
    const result = await onMark({
      kind,
      statement: statement.trim(),
      sourceSeq: message.seq,
      assigneeUserId: commitment && assignee !== "" ? assignee : undefined,
      // The end of the day chosen, in the person's own time zone.
      dueAt: commitment && due !== "" ? new Date(`${due}T23:59:59`).toISOString() : undefined,
      ...choice,
    });
    setSubmitting(false);
    if (result.ok) {
      onClose();
      return;
    }
    if (result.failure === "refused" && result.code === "possible_duplicate" && result.similar) {
      setSimilar(result.similar);
      return;
    }
    setError(
      result.failure === "refused"
        ? refusalText(result.code, result.message)
        : memoryFailureText(result.failure === "unauthenticated" ? "unexpected" : result.failure),
    );
  }

  return (
    <FormDialog
      open
      onClose={onClose}
      title="Mark as decision"
      description="Everyone in this Room sees it in Room memory, with this message as its source."
      submitLabel={`Save ${KIND_LABELS[kind].toLowerCase()}`}
      submittingText="Saving…"
      onSubmit={() => void submit()}
      submitting={submitting}
      dirty={statement !== initial}
      submitError={error}
      submitDisabled={statement.trim().length < 15 || similar.length > 0}
      size="medium"
    >
      <div className="flex flex-col gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor="memory-kind" className="text-13 leading-5 font-normal">
            Kind
          </FieldLabel>
          <select
            id="memory-kind"
            value={kind}
            onChange={(event) => {
              const chosen = Object.keys(KIND_LABELS).find((each) => each === event.target.value);
              if (chosen === "decision" || chosen === "commitment" || chosen === "fact" || chosen === "open_question")
                setKind(chosen);
            }}
            disabled={submitting}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor="memory-statement" className="text-13 leading-5 font-normal">
            What to remember
          </FieldLabel>
          <Textarea
            id="memory-statement"
            value={statement}
            maxLength={MEMORY_STATEMENT_MAX}
            onChange={(event) => {
              setStatement(event.target.value);
              setSimilar([]);
            }}
            readOnly={submitting}
            aria-describedby="memory-statement-hint"
            className="text-sm"
          />
          <FieldDescription id="memory-statement-hint" className="text-xs leading-normal">
            One sentence, 15 to {MEMORY_STATEMENT_MAX} characters. {statement.length}/{MEMORY_STATEMENT_MAX}
          </FieldDescription>
        </Field>
        {kind === "commitment" && (
          <div className="flex gap-3 max-sm:flex-col">
            <Field className="flex-1 gap-2">
              <FieldLabel htmlFor="memory-assignee" className="text-13 leading-5 font-normal">
                Assigned to
              </FieldLabel>
              <select
                id="memory-assignee"
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
                disabled={submitting}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">No one yet</option>
                {members.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field className="flex-1 gap-2">
              <FieldLabel htmlFor="memory-due" className="text-13 leading-5 font-normal">
                Due
              </FieldLabel>
              <Input
                id="memory-due"
                type="date"
                value={due}
                onChange={(event) => setDue(event.target.value)}
                readOnly={submitting}
                className="h-10"
              />
            </Field>
          </div>
        )}
        {similar.length > 0 && (
          <div role="alert" className="flex flex-col gap-2 rounded-lg border border-border p-3 text-13">
            <p className="font-medium">Similar in Room memory</p>
            <ul className="flex flex-col gap-2">
              {similar.map((item) => (
                <li key={item.memoryId} className="flex flex-col gap-2">
                  <p className="text-muted-foreground">“{item.statement}”</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={submitting}
                      onClick={() => void submit({ supersedesId: item.memoryId })}
                    >
                      Replace it
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={submitting}
              onClick={() => void submit({ keepSimilar: true })}
            >
              Keep both
            </Button>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

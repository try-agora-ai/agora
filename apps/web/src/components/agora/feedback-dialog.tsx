import { FEEDBACK_MAX_LENGTH, FeedbackBody, type FeedbackKind } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { type ApiClient, fetchFeedbackAvailable, sendFeedback } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

const KINDS: Array<{ value: FeedbackKind; label: string }> = [
  { value: "problem", label: "Problem" },
  { value: "idea", label: "Idea" },
  { value: "other", label: "Other" },
];

const FAILED = "Your feedback couldn't be sent. Check your connection and try again.";

/** #1232: whether "Send feedback" is offered: only where the API has the team's address, asked once per session. */
export function useFeedbackAvailable(client: ApiClient): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchFeedbackAvailable(client, controller.signal).then((answer) => {
      if (!controller.signal.aborted) setAvailable(answer);
    });
    return () => controller.abort();
  }, [client]);
  return available;
}

type Props = {
  client: ApiClient;
  open: boolean;
  onClose: () => void;
  /** The path of the web the person is on: it goes with the feedback, ids only. */
  screen: string;
};

/**
 * #1232: "Send feedback" from the profile menu. A text and a kind go to the Agora team by email, with the screen and the
 * web's version; once sent, the dialog says so. A failure keeps the text, to send again.
 */
export function FeedbackDialog({ client, open, onClose, screen }: Props) {
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [text, setText] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  function close() {
    setKind("problem");
    setText("");
    setRefusal(null);
    setSubmitError(null);
    setSent(false);
    onClose();
  }

  async function submit() {
    if (sent) {
      close();
      return;
    }
    // The contract the API applies, so an empty or too long text never leaves the dialog.
    const body = FeedbackBody.safeParse({ kind, text, screen, appVersion: import.meta.env.VITE_APP_VERSION });
    if (!body.success) {
      // Stryker disable next-line OptionalChaining: a failed parse always has an issue.
      setRefusal(body.error.issues[0]?.message ?? "Check your feedback.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const result = await sendFeedback(client, body.data);
    setSubmitting(false);
    if (result.ok) setSent(true);
    else setSubmitError(result.failure === "refused" ? result.message : FAILED);
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Send feedback"
      description={
        sent ? "Thanks! The Agora team got your feedback." : "Tell the Agora team what broke or what you are missing."
      }
      submitLabel="Send"
      submittingText="Sending…"
      onSubmit={() => void submit()}
      submitting={submitting}
      dirty={text !== ""}
      submitError={submitError}
      closeOnly={sent}
    >
      {!sent && (
        <div className="flex flex-col gap-4">
          <FieldSet className="gap-2">
            <FieldLegend variant="label" className="mb-0 text-13 leading-5 font-normal">
              Kind
            </FieldLegend>
            <div className="flex gap-2">
              {KINDS.map((option) => (
                <label
                  key={option.value}
                  className={cn(
                    "cursor-pointer rounded-md border px-3 py-1.5 text-13 leading-5 has-focus-visible:ring-2 has-focus-visible:ring-ring",
                    kind === option.value ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
                  )}
                >
                  <input
                    type="radio"
                    name="feedback-kind"
                    value={option.value}
                    checked={kind === option.value}
                    disabled={submitting}
                    onChange={() => setKind(option.value)}
                    className="sr-only"
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </FieldSet>
          <Field className="gap-2">
            <FieldLabel htmlFor="feedback-text" className="text-13 leading-5 font-normal">
              Feedback
            </FieldLabel>
            <Textarea
              id="feedback-text"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setRefusal(null);
              }}
              aria-invalid={refusal !== null}
              aria-describedby="feedback-hint"
              readOnly={submitting}
              rows={5}
              className="text-sm aria-invalid:ring-0 md:text-sm"
            />
            <FieldDescription
              id="feedback-hint"
              role={refusal === null ? undefined : "alert"}
              className={cn("text-xs leading-normal", refusal !== null && "text-destructive")}
            >
              {refusal ?? `Up to ${FEEDBACK_MAX_LENGTH} characters. Don't include passwords or private data.`}
            </FieldDescription>
          </Field>
        </div>
      )}
    </FormDialog>
  );
}

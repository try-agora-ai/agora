import { ArrowUp } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type Ref, useId, useImperativeHandle, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils.ts";
import { TypingLine } from "./typing-line.tsx";

/** What the Room does with the composer from outside: give back a message the API refused. */
export type RoomComposerHandle = { giveBack: (text: string, message: string) => void };

type Props = {
  roomName: string;
  /** A message ready to send, already trimmed. */
  onSend: (text: string) => void;
  /** Every change of the text being written, including the empty composer after a send (#15). */
  onDraftChange: (text: string) => void;
  /** The names of who else is writing in the Room now (#15). */
  typingNames: string[];
  ref?: Ref<RoomComposerHandle>;
};

// The same limit as the API's; checked here too so the person learns it without losing the text.
const MAX_MESSAGE_LENGTH = 20_000;
// Founder's decision (#111): the counter shows from 95% of the limit.
const NEAR_LIMIT_LENGTH = 19_000;
const TOO_LONG_TEXT = "This message is too long. Shorten it to send.";

function refusalOf(text: string): string | null {
  if (text.trim() === "") return "Write a message before sending it.";
  if (text.trim().length > MAX_MESSAGE_LENGTH) return TOO_LONG_TEXT;
  return null;
}

/**
 * Figma: Conversation / Composer, State=Error empty, Error too long and Near limit. The line above the composer: what
 * to fix, red, and the counter from 19,000 characters, red only over the limit.
 */
function composerNote(text: string, refusal: string | null) {
  const length = text.trim().length;
  const error = refusal ?? (length > MAX_MESSAGE_LENGTH ? TOO_LONG_TEXT : null);
  const counter =
    length >= NEAR_LIMIT_LENGTH
      ? `${length.toLocaleString("en-US")} / ${MAX_MESSAGE_LENGTH.toLocaleString("en-US")}`
      : null;
  if (error !== null) return { error, text: error, counter };
  if (counter !== null) return { error: null, text: "Messages can have up to 20,000 characters.", counter };
  return null;
}

/** Figma: Conversation / Composer. The message being written, what to fix in it, and the send button. */
export function RoomComposer({ roomName, onSend, onDraftChange, typingNames, ref }: Props) {
  const [draft, setDraft] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const note = composerNote(draft, refusal);
  const noteId = useId();

  useImperativeHandle(
    ref,
    () => ({
      giveBack(text, message) {
        setRefusal(message);
        // Give the text back, unless the person already started another message.
        setDraft((current) => (current === "" ? text : current));
      },
    }),
    [],
  );

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft;
    const refused = refusalOf(text);
    setRefusal(refused);
    if (refused !== null) return;
    setDraft("");
    onDraftChange("");
    onSend(text.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <div className="flex shrink-0 flex-col gap-2">
      <TypingLine names={typingNames} />
      {note !== null && (
        <div id={noteId} className="flex items-center justify-between gap-3 text-xs leading-[18px]">
          {note.error !== null ? (
            <p role="alert" className="font-medium text-destructive">
              {note.error}
            </p>
          ) : (
            <p className="text-muted-foreground">{note.text}</p>
          )}
          {note.counter !== null && (
            <p
              className={cn("shrink-0", note.error !== null ? "font-medium text-destructive" : "text-muted-foreground")}
            >
              {note.counter}
            </p>
          )}
        </div>
      )}
      <form
        onSubmit={submit}
        className={cn(
          "flex h-28 shrink-0 flex-col gap-4 rounded-[var(--composer-radius)] border border-border p-4 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring",
          note?.error &&
            "border-destructive ring-1 ring-destructive focus-within:border-destructive focus-within:ring-destructive",
        )}
      >
        <Textarea
          aria-label="Message"
          placeholder={`Message ${roomName}…`}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            onDraftChange(event.target.value);
            // Founder's decision (#111): the warning goes away as soon as the person types.
            setRefusal(null);
          }}
          onKeyDown={onKeyDown}
          aria-invalid={note?.error != null}
          aria-describedby={note !== null ? noteId : undefined}
          // Founder's decision (#108): opening a Room puts the cursor in the composer, ready to write.
          autoFocus
          className="min-h-0 flex-1 resize-none rounded-none border-0 p-0 text-sm leading-[21px] shadow-none focus-visible:ring-0 aria-invalid:ring-0"
        />
        <div className="flex h-9 items-center justify-end gap-3">
          <Button type="submit" size="icon" className="size-9 rounded-[10px]" aria-label="Send message">
            <ArrowUp className="size-5" />
          </Button>
        </div>
      </form>
    </div>
  );
}

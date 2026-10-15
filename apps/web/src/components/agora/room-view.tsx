import type { MeResponse, RoomResponse } from "@agora/contracts";
import { ArrowUp, Hash } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { createTypingSignal } from "@/lib/typing-signal.ts";
import { cn } from "@/lib/utils.ts";
import { HistoryLoader } from "./history-loader.tsx";
import { RoomMessage } from "./room-message.tsx";
import { TypingLine } from "./typing-line.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { WorkHeader } from "./work-header.tsx";

type Props = {
  client: ApiClient;
  /** The tab's realtime connection, shared by the Rooms it opens. */
  realtime: Realtime;
  room: RoomResponse;
  user: MeResponse["user"];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

// The same limit as the API's; checked here too so the person learns it without losing the text.
const MAX_MESSAGE_LENGTH = 20_000;
// Founder's decision (#111): the counter shows from 95% of the limit.
const NEAR_LIMIT_LENGTH = 19_000;
const TOO_LONG_TEXT = "This message is too long. Shorten it to send.";
// How close to the top the conversation must be scrolled to fetch older messages.
const LOAD_OLDER_THRESHOLD_PX = 48;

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

/**
 * Figma: Journey / 01 / Room ready, Work · current and Room / Empty / New room. The header, the conversation by seq,
 * or the start of the Room while it has no messages, and the composer.
 */
export function RoomView({ client, realtime, room, user, failureText, onSignedOut }: Props) {
  const [draft, setDraft] = useState("");
  const [typingSignal] = useState(() => createTypingSignal((typing) => realtime.typing(room.id, typing)));
  // Leaving the Room with text in the composer ends the typing at once instead of after it expires.
  useEffect(() => () => typingSignal.changed(""), [typingSignal]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const onRefused = useCallback((text: string, message: string) => {
    setRefusal(message);
    // Give the text back, unless the person already started another message.
    setDraft((current) => (current === "" ? text : current));
  }, []);
  const log = useRoomLog({ client, realtime, roomId: room.id, failureText, onSignedOut, onRefused });
  const note = composerNote(draft, refusal);
  const noteId = useId();
  const conversation = useRef<HTMLElement>(null);
  // Distance from the bottom while older messages load, so the reading position does not jump when they arrive.
  const keepFromBottom = useRef<number | null>(null);
  const stickToBottom = useRef(true);
  const names = new Map(room.members.map((member) => [member.userId, member.name]));
  const isAdmin = room.members.some((member) => member.userId === user.id && member.role === "admin");

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    if (log.loadingOlder) {
      // Measured with the loading line already on top, so it shows (#111) and only the older page is compensated.
      keepFromBottom.current ??= element.scrollHeight - element.scrollTop;
    } else if (keepFromBottom.current !== null) {
      // The older page is on screen: the message being read stays where it was (#111).
      element.scrollTop = element.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  });

  function onScroll() {
    const element = conversation.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < LOAD_OLDER_THRESHOLD_PX;
    if (element.scrollTop <= LOAD_OLDER_THRESHOLD_PX && log.hasOlder && !log.loadingOlder && !log.olderFailed) {
      void log.loadOlder();
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft;
    const refused = refusalOf(text);
    setRefusal(refused);
    if (refused !== null) return;
    setDraft("");
    typingSignal.changed("");
    stickToBottom.current = true;
    // Never waits for the network: the message joins the conversation as sending and is retried by itself (#13).
    log.send(text.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <WorkHeader title={room.name} />
      <section
        ref={conversation}
        role="log"
        aria-label="Conversation"
        onScroll={onScroll}
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto"
      >
        {log.history.kind === "loading" && <HistoryLoader kind="opening" />}
        {log.history.kind === "failed" && <p role="alert">{log.history.message}</p>}
        {log.history.kind === "loaded" && log.events.length === 0 && log.pending.length === 0 && (
          <div className="flex flex-1 items-center justify-center">
            <WorkEmptyState
              icon={Hash}
              title={`This is the start of ${room.name}`}
              description="Add people and agents to work together here. Everyone in the Room sees the whole conversation."
            >
              {isAdmin && (
                <>
                  {/* Adding people and agents comes with #14 and #17; the admin already sees where it will be. */}
                  <Button variant="outline" disabled>
                    Add people
                  </Button>
                  <Button variant="outline" disabled>
                    Add agent
                  </Button>
                </>
              )}
            </WorkEmptyState>
          </div>
        )}
        {log.loadingOlder && <HistoryLoader kind="earlier" />}
        {log.olderFailed && !log.loadingOlder && (
          <HistoryLoader kind="earlier-failed" onRetry={() => void log.loadOlder()} />
        )}
        {log.events.map((event) => (
          <RoomMessage
            key={event.seq}
            side={event.author.id === user.id ? "end" : "start"}
            authorName={names.get(event.author.id) ?? "Unknown person"}
            text={event.payload.text}
          />
        ))}
        {log.pending.map((message) => (
          <RoomMessage
            key={message.eventId}
            side="end"
            authorName={user.name}
            text={message.text}
            delivery={{
              status: message.status,
              writtenAt: message.writtenAt,
              onRetry: () => log.retry(message.eventId),
            }}
          />
        ))}
      </section>
      <div className="flex shrink-0 flex-col gap-2">
        <TypingLine
          names={log.typing.map((author) => names.get(author.id) ?? (author.type === "agent" ? "An agent" : "Someone"))}
        />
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
                className={cn(
                  "shrink-0",
                  note.error !== null ? "font-medium text-destructive" : "text-muted-foreground",
                )}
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
            placeholder={`Message ${room.name}…`}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              typingSignal.changed(event.target.value);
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
    </div>
  );
}

import type { MeResponse, RoomResponse } from "@agora/contracts";
import { ArrowUp, Hash } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useRoomLog } from "@/hooks/use-room-log.ts";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { RoomMessage } from "./room-message.tsx";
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
// How close to the top the conversation must be scrolled to fetch older messages.
const LOAD_OLDER_THRESHOLD_PX = 48;

function refusalOf(text: string): string | null {
  if (text.trim() === "") return "Write a message before sending it.";
  if (text.trim().length > MAX_MESSAGE_LENGTH) return "Use at most 20,000 characters in a message.";
  return null;
}

/**
 * Figma: Journey / 01 / Room ready, Work · current and Room / Empty / New room. The header, the conversation by seq,
 * or the start of the Room while it has no messages, and the composer.
 */
export function RoomView({ client, realtime, room, user, failureText, onSignedOut }: Props) {
  const [draft, setDraft] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const onRefused = useCallback((text: string, message: string) => {
    setRefusal(message);
    // Give the text back, unless the person already started another message.
    setDraft((current) => (current === "" ? text : current));
  }, []);
  const log = useRoomLog({ client, realtime, roomId: room.id, failureText, onSignedOut, onRefused });
  const conversation = useRef<HTMLElement>(null);
  // Distance from the bottom before older messages are added on top, so the reading position does not jump.
  const keepFromBottom = useRef<number | null>(null);
  const stickToBottom = useRef(true);
  const names = new Map(room.members.map((member) => [member.userId, member.name]));
  const isAdmin = room.members.some((member) => member.userId === user.id && member.role === "admin");

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    if (keepFromBottom.current !== null) {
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
    if (element.scrollTop <= LOAD_OLDER_THRESHOLD_PX && log.hasOlder && !log.loadingOlder) {
      keepFromBottom.current = element.scrollHeight - element.scrollTop;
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
        {log.history.kind === "loading" && <Skeleton className="h-16 w-[540px] max-w-full rounded-2xl" />}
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
        {log.loadingOlder && <Skeleton className="h-16 w-[540px] max-w-full shrink-0 rounded-2xl" />}
        {/* Changes of members are in the log too (#10); their lines on screen come with #14. */}
        {log.events.map(
          (event) =>
            event.type === "message.posted" && (
              <RoomMessage
                key={event.seq}
                side={event.author.id === user.id ? "end" : "start"}
                authorName={names.get(event.author.id) ?? "Unknown person"}
                text={event.payload.text}
              />
            ),
        )}
        {log.pending.map((message) => (
          <RoomMessage
            key={message.eventId}
            side="end"
            authorName={user.name}
            text={message.text}
            status={message.status}
            onRetry={() => log.retry(message.eventId)}
          />
        ))}
      </section>
      <form
        onSubmit={submit}
        className="flex h-28 shrink-0 flex-col gap-4 rounded-[var(--composer-radius)] border border-border p-4 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring"
      >
        <Textarea
          aria-label="Message"
          placeholder={`Message ${room.name}…`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          aria-invalid={refusal !== null}
          // Founder's decision (#108): opening a Room puts the cursor in the composer, ready to write.
          autoFocus
          className="min-h-0 flex-1 resize-none rounded-none border-0 p-0 text-sm leading-[21px] shadow-none focus-visible:ring-0"
        />
        <div className="flex h-9 items-center justify-end gap-3">
          {refusal !== null && (
            <p role="alert" className="flex-1 text-xs text-destructive">
              {refusal}
            </p>
          )}
          <Button type="submit" size="icon" className="size-9 rounded-[10px]" aria-label="Send message">
            <ArrowUp className="size-5" />
          </Button>
        </div>
      </form>
    </div>
  );
}

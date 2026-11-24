import { LockKeyhole } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { CitedSource } from "@/lib/citations.ts";
import { formatDateTime } from "@/lib/date-format.ts";
import { SidePanelHeader } from "./side-panel-header.tsx";
import { SourceItem } from "./source-item.tsx";

type Props = {
  roomName: string;
  /** #801: where the answers come from, in a conversation, which has no members. */
  scope?: string;
  /** The reply whose "N sources" opened the panel, with what its citations are now (#285); `null` before any. */
  reply: { agentName: string; text: string; createdAt: string; citations: CitedSource[] } | null;
  onViewAnswer: () => void;
  /** To Room details; a conversation (#801) has none. */
  onBack?: (() => void) | undefined;
  onClose: () => void;
  /**
   * #687: the openings by "N sources" not yet answered; each one takes the focus to the sources, so a screen reader
   * hears them, and is then given back with `onSourcesFocused`, so reading elsewhere in the panel does not move the focus.
   */
  sourcesOpened: number;
  onSourcesFocused: () => void;
};

/** #687: the list of sources "N sources" controls (`aria-controls`); one side panel is on the page at a time. */
export const ROOM_CONTEXT_SOURCES_ID = "room-context-sources";

/**
 * agora-design-system, the Room context view of the side panel (workbench, `context-content`; #435): the sources of the
 * reply whose "N sources" opened it, each once, in the order of its numbers, a deleted one saying so. Why the reply
 * cited each is in its chips; this is the list. Skills, which the prototype lists beside, the product does not have.
 */
export function RoomContext({
  roomName,
  scope = "Agents answer only from what every member of the Room can read.",
  reply,
  onBack,
  onClose,
  sourcesOpened,
  onSourcesFocused,
  onViewAnswer,
}: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focused = useRef(onSourcesFocused);
  focused.current = onSourcesFocused;
  useEffect(() => {
    if (sourcesOpened === 0) return;
    heading.current?.focus();
    focused.current();
  }, [sourcesOpened]);
  function closeOnEscape(event: KeyboardEvent) {
    if (event.key === "Escape") onClose();
  }
  return (
    <aside
      aria-label="Sources"
      onKeyDown={closeOnEscape}
      data-scale="interface"
      // #1310: 96 units of the interface role, 432 px: the 400 of #846 a type step up, short of stealing the conversation.
      className="flex h-svh w-96 max-w-full shrink-0 max-xl:absolute max-xl:inset-0 max-xl:z-30 max-xl:w-full flex-col overflow-y-auto border-l border-border bg-muted text-13 leading-normal"
    >
      <div className="sticky top-0 z-30 bg-muted">
        <SidePanelHeader title="Sources" onBack={onBack} onClose={onClose} />
      </div>
      <div className="flex flex-1 flex-col">
        {reply === null ? (
          <p className="p-5 text-muted-foreground">Open the sources of an agent's reply to see them here.</p>
        ) : (
          <section id={ROOM_CONTEXT_SOURCES_ID} aria-label="Sources" className="flex flex-col gap-3 p-5">
            <div className="flex flex-col gap-1">
              <h3 ref={heading} tabIndex={-1} className="text-sm leading-normal font-semibold outline-none">
                {reply.agentName} · selected answer
              </h3>
              <p className="text-xs text-muted-foreground">
                {roomName} · {formatDateTime(new Date(reply.createdAt))}
              </p>
              <p className="line-clamp-3 break-words">{reply.text}</p>
              <Button variant="outline" size="sm" className="self-start" onClick={onViewAnswer}>
                View answer
              </Button>
            </div>
            <ol className="flex flex-col">
              {reply.citations.map((cited) => (
                <SourceItem key={cited.number} cited={cited} />
              ))}
            </ol>
          </section>
        )}
        <p className="mt-auto flex gap-2 border-t border-border p-5 text-muted-foreground">
          <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0" />
          {scope}
        </p>
      </div>
    </aside>
  );
}

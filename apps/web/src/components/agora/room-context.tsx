import { LockKeyhole } from "lucide-react";
import type { KeyboardEvent } from "react";
import type { CitedSource } from "@/lib/citations.ts";
import { SidePanelHeader, type SidePanelView } from "./side-panel-header.tsx";
import { SourceItem } from "./source-item.tsx";

type Props = {
  roomName: string;
  /** The reply whose "N sources" opened the panel, with what its citations are now (#285); `null` before any. */
  reply: { agentName: string; citations: CitedSource[] } | null;
  onView: (view: SidePanelView) => void;
  onClose: () => void;
};

/**
 * agora-design-system, the Room context view of the side panel (workbench, `context-content`; #435): the sources of the
 * reply whose "N sources" opened it, each once, in the order of its numbers, a deleted one saying so. Why the reply
 * cited each is in its chips; this is the list. Skills, which the prototype lists beside, the product does not have.
 */
export function RoomContext({ roomName, reply, onView, onClose }: Props) {
  function closeOnEscape(event: KeyboardEvent) {
    if (event.key === "Escape") onClose();
  }
  return (
    <aside
      aria-label="Room context"
      onKeyDown={closeOnEscape}
      className="flex h-svh w-100 shrink-0 flex-col overflow-y-auto border-l border-border bg-muted text-13 leading-normal"
    >
      <div className="sticky top-0 z-20 bg-muted">
        <SidePanelHeader view="context" onView={onView} onClose={onClose} />
        <div className="flex flex-col gap-1 border-b border-border px-5 pt-4 pb-4">
          <h2 className="min-w-0 font-serif text-2xl leading-display wrap-anywhere">{roomName}</h2>
          <p className="text-muted-foreground">Shared context for this Room</p>
        </div>
      </div>
      {reply === null ? (
        <p className="p-5 text-muted-foreground">Open the sources of an agent's reply to see them here.</p>
      ) : (
        <section aria-label="Sources" className="flex flex-col gap-3 p-5">
          <div className="flex flex-col gap-1">
            <h3 className="text-sm leading-normal font-semibold">Sources</h3>
            <p className="text-muted-foreground">{`What ${reply.agentName}'s reply cites, in the order of its numbers.`}</p>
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
        Agents answer only from what every member of the Room can read.
      </p>
    </aside>
  );
}

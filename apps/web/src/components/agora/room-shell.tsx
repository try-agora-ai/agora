import { ArrowUp, AtSign } from "lucide-react";
import type { ReactNode } from "react";
import { HistoryLoader } from "./history-loader.tsx";
import { WorkHeader } from "./work-header.tsx";

type Props = {
  /** The name the list of Rooms already knows; empty for a Room the list does not have. */
  roomName: string;
  /** When the person chose the Room, from which the skeleton's second is counted (#111). */
  since: number;
  /** Whether the person writes in the Room, as the list says; a Room it does not list waits without a composer. */
  member: boolean;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** ADR-0086: a conversation of the personal chat: its title alone in the header, and the composer asks Metis. */
  personal: boolean;
};

/**
 * #471: a Room while it is read, from what the list of Rooms knows: the header with its name and the composer, in the
 * places the Room puts them, so choosing a Room never takes them off the screen; only the conversation waits, with the
 * message skeleton one second after the click, as it shows once the Room is read. It only holds the places, light so
 * the click does not wait on it: inert and
 * hidden from assistive technology, as the skeleton before it, since the Room's settings, its access period (#3, P5),
 * who can be mentioned and the focus in the composer (#108) come with the Room's reading.
 */
export function RoomShell({ roomName, since, member, banner, personal }: Props) {
  return (
    <div inert aria-hidden className="flex h-svh">
      <div className="flex h-svh min-w-0 flex-1 flex-col gap-5 px-4 pt-4 pb-5 sm:px-6 [&>:not(header)]:mx-auto [&>:not(header)]:w-full [&>:not(header)]:max-w-5xl [&>[data-composer-area]]:-mt-3">
        {personal ? (
          <WorkHeader context="Work" title={roomName} />
        ) : (
          <WorkHeader
            context="Room"
            title={roomName}
            online={[]}
            settingsOpen={false}
            toggleSettings={() => undefined}
          />
        )}
        {banner}
        <section
          aria-label="Conversation"
          aria-busy
          data-no-scrollbar=""
          className="flex min-h-0 flex-1 flex-col justify-end-safe gap-5 overflow-y-auto"
        >
          <HistoryLoader kind="opening" since={since} />
        </section>
        {member && (
          // The composer's box as the Room draws it, without the composer: nothing to type in yet.
          <div data-composer-area="" className="flex shrink-0 flex-col gap-2">
            <div
              data-slot="composer"
              className="flex h-28 shrink-0 flex-col gap-4 rounded-composer border border-border p-4"
            >
              <p className="min-h-0 flex-1 text-sm leading-normal text-muted-foreground">
                {personal ? "Ask Metis…" : `Message ${roomName}…`}
              </p>
              <div className="flex h-9 items-center justify-between gap-3">
                <span className="flex size-8 items-center justify-center text-muted-foreground">
                  <AtSign className="size-5" />
                </span>
                <span className="flex size-9 items-center justify-center rounded-md bg-primary text-primary-foreground">
                  <ArrowUp className="size-5" />
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

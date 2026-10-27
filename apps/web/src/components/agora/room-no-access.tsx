import { Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Notice } from "./notice.tsx";
import { WorkHeader } from "./work-header.tsx";

type Props = {
  roomName: string;
  /** The stream ended with the Room open (#3, E5): the notice says why the screen changed in front of the person. */
  changedWhileOpen: boolean;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * design/299-room-access, Work / No access / Room open and Stream ended (#310): a Room the person is suspended in shows
 * its name alone and why, never anything of its conversation, its members or its Collections (#3, P5). Assembled on
 * the screen, as the empty state of the Collections panel (#242).
 */
export function RoomNoAccess({ roomName, changedWhileOpen, banner }: Props) {
  const title = useRef<HTMLHeadingElement>(null);
  // #497: the composer the person was in went with the conversation, and the focus with it, to the body. It goes to
  // what replaced them; focus they had moved elsewhere, as to the sidebar, stays where it is.
  useEffect(() => {
    if (changedWhileOpen && (document.activeElement === null || document.activeElement === document.body)) {
      title.current?.focus();
    }
  }, [changedWhileOpen]);
  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <WorkHeader context="Work" title={roomName} />
      {banner}
      {changedWhileOpen && (
        <Notice variant="info">{`Your access to ${roomName} changed while you had it open.`}</Notice>
      )}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-muted">
          <Lock aria-hidden className="size-5 text-muted-foreground" />
        </span>
        <h2 ref={title} tabIndex={-1} className="text-sm leading-normal font-semibold outline-none">
          No access
        </h2>
        <p className="max-w-100 text-center text-13 leading-normal text-muted-foreground">
          You no longer have access to a Collection this Room uses. An Owner can give it back.
        </p>
      </div>
    </div>
  );
}

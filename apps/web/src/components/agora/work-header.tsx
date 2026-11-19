import { BookMarked, PanelRight, PanelRightClose, Video } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { PeopleGroup } from "./people-group.tsx";

type Props =
  | {
      /** pen.dev: Context=Work, the title alone ("Work", "Agents"). */
      context: "Work";
      title: string;
      /** pen.dev: the Action a screen turns on, as New agent in Library → Agents (#178). */
      action?: ReactNode;
      /** ADR-0137 (#1203): a face before the title, as a direct message's other person. */
      face?: ReactNode;
    }
  | {
      /** Context=Room: the Room's name opens Room details. */
      context: "Room";
      title: string;
      /** pen.dev: Online=Yes|No. Who else has the Room open (#15); empty shows nothing. */
      online: Array<{ userId: string; name: string; photoVersion?: string | null }>;
      /** Whether Room details is open; the name and the panel icon open it at People and close it. */
      settingsOpen: boolean;
      toggleSettings: (trigger: HTMLElement) => void;
      /** #635: the online faces open Room details at People, wherever it was. */
      showPeople?: (trigger: HTMLElement) => void;
      /** The Room name, which takes the focus back when the panel opened by the address closes. */
      settingsRef?: Ref<HTMLButtonElement>;
      /** #1043: "Add agent to call", before the Room's other buttons; absent, the header has none. */
      callAction?: ReactNode;
      /** #988: whether Room memory is open, and its button; absent, the header has none. */
      memoryOpen?: boolean;
      toggleMemory?: (trigger: HTMLElement) => void;
      /** #1043: whether Meetings is open, and its button; absent, the header has none. */
      meetingsOpen?: boolean;
      toggleMeetings?: (trigger: HTMLElement) => void;
    };

const settingsAction = (open: boolean) => (open ? "Close Room details" : "Open Room details");

/**
 * pen.dev: Work / Header (design/spike-pen/build-lib.mjs, #90). Same height and place in and out of a Room. Room
 * context and Metis come with epics #2 and #5.
 */
export function WorkHeader(props: Props) {
  return (
    // #478: below the breakpoint, room on the left for the sidebar drawer's button.
    <header className="flex h-13 shrink-0 items-center gap-3 max-md:pl-5">
      <h1 className="flex min-w-0 flex-1 text-lg leading-normal font-semibold">
        {props.context === "Room" ? (
          // agora-design-system, #419: the Room's name opens Room details. Named by the name, so the heading keeps it.
          // #886: no arrow beside it, which would promise a menu.
          <button
            type="button"
            ref={props.settingsRef}
            title={settingsAction(props.settingsOpen)}
            aria-expanded={props.settingsOpen}
            onClick={(event) => props.toggleSettings(event.currentTarget)}
            className="flex min-w-0 items-center gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="truncate">{props.title}</span>
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            {props.face}
            <span className="truncate">{props.title}</span>
          </span>
        )}
      </h1>
      {props.context === "Work" ? (
        props.action
      ) : (
        <>
          <PeopleGroup who="online" people={props.online} onOpen={props.showPeople} />
          {props.callAction}
          {props.toggleMeetings && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Meetings"
              title={props.meetingsOpen ? "Close Meetings" : "Open Meetings"}
              aria-expanded={props.meetingsOpen ?? false}
              onClick={(event) => props.toggleMeetings?.(event.currentTarget)}
              className="shrink-0 text-foreground hover:text-foreground"
            >
              <Video aria-hidden />
            </Button>
          )}
          {props.toggleMemory && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Room memory"
              title={props.memoryOpen ? "Close Room memory" : "Open Room memory"}
              aria-expanded={props.memoryOpen ?? false}
              onClick={(event) => props.toggleMemory?.(event.currentTarget)}
              className="shrink-0 text-foreground hover:text-foreground"
            >
              <BookMarked aria-hidden />
            </Button>
          )}
          {/* #886: the same name open or closed, as aria-expanded says which; the verb only in the tooltip. */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger
                asChild
                // Closing the panel gives this button the focus; only a keyboard user is shown the tooltip then.
                onFocus={(event) => {
                  if (!event.currentTarget.matches(":focus-visible")) event.preventDefault();
                }}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Room details"
                  aria-expanded={props.settingsOpen}
                  onClick={(event) => props.toggleSettings(event.currentTarget)}
                  className="shrink-0 text-foreground hover:text-foreground"
                >
                  {props.settingsOpen ? <PanelRightClose aria-hidden /> : <PanelRight aria-hidden />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{settingsAction(props.settingsOpen)}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </>
      )}
    </header>
  );
}

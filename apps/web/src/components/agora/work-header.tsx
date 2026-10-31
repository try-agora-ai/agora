import { ChevronDown, Settings } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { PeopleGroup } from "./people-group.tsx";

type Props =
  | {
      /** pen.dev: Context=Work, the title alone ("Work", "Agents"). */
      context: "Work";
      title: string;
      /** pen.dev: the Action a screen turns on, as New agent in Library → Agents (#178). */
      action?: ReactNode;
    }
  | {
      /** Context=Room: the Room's name and the triggers of Room settings (#420). */
      context: "Room";
      title: string;
      /** pen.dev: Online=Yes|No. Who else has the Room open (#15); empty shows nothing. */
      online: Array<{ userId: string; name: string }>;
      /** Whether Room settings is open; the name and the gear open it, at People, and close it. */
      settingsOpen: boolean;
      toggleSettings: (trigger: HTMLElement) => void;
      /** #635: the online faces open Room settings at People, wherever it was. */
      showPeople?: (trigger: HTMLElement) => void;
      /** The gear, which takes the focus back when the panel opened by the address closes. */
      settingsRef?: Ref<HTMLButtonElement>;
    };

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
          // agora-design-system, #419: the Room's name opens Room settings. Named by the name, so the heading keeps it.
          <button
            type="button"
            title="Open Room settings"
            aria-expanded={props.settingsOpen}
            onClick={(event) => props.toggleSettings(event.currentTarget)}
            className="flex min-w-0 items-center gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="truncate">{props.title}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ) : (
          <span className="truncate">{props.title}</span>
        )}
      </h1>
      {props.context === "Work" ? (
        props.action
      ) : (
        <>
          <PeopleGroup who="online" people={props.online} onOpen={props.showPeople} />
          <Button
            variant="ghost"
            size="icon"
            // #419: open or closed, the gear is the icon alone.
            className="size-9 aria-expanded:bg-transparent aria-expanded:text-primary"
            ref={props.settingsRef}
            aria-label="Room settings"
            aria-expanded={props.settingsOpen}
            onClick={(event) => props.toggleSettings(event.currentTarget)}
          >
            <Settings className="size-5" />
          </Button>
        </>
      )}
    </header>
  );
}

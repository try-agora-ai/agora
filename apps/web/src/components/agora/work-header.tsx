import { Layers, Pencil, Users } from "lucide-react";
import type { ReactNode } from "react";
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
      /** pen.dev: Context=Room, the Room's name and its buttons. */
      context: "Room";
      title: string;
      /** pen.dev: Online=Yes|No. Who else has the Room open (#15); empty shows nothing. */
      online: Array<{ userId: string; name: string }>;
      /** pen.dev: Rename=Yes|No. Only an admin may rename (#115), so a member's header leaves it out. */
      rename?: () => void;
      /** Whether the Collections panel is open (#259): its button sits before Members (design/242-room-collections). */
      collectionsOpen: boolean;
      toggleCollections: () => void;
      /** Whether the Members panel is open (#14). */
      membersOpen: boolean;
      toggleMembers: () => void;
    };

/**
 * pen.dev: Work / Header (design/spike-pen/build-lib.mjs, #90). Same height and place in and out of a Room. Room
 * context and Metis come with epics #2 and #5.
 */
export function WorkHeader(props: Props) {
  return (
    <header className="flex h-13 shrink-0 items-center gap-3">
      <h1 className="flex-1 truncate text-lg leading-normal font-semibold">{props.title}</h1>
      {props.context === "Work" ? (
        props.action
      ) : (
        <>
          <PeopleGroup who="online" people={props.online} />
          {props.rename && (
            <Button variant="ghost" size="icon" className="size-9" aria-label="Rename Room" onClick={props.rename}>
              <Pencil className="size-5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-9 aria-expanded:bg-secondary"
            aria-label="Collections"
            aria-expanded={props.collectionsOpen}
            onClick={props.toggleCollections}
          >
            <Layers className="size-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-9 aria-expanded:bg-secondary"
            aria-label="Members"
            aria-expanded={props.membersOpen}
            onClick={props.toggleMembers}
          >
            <Users className="size-5" />
          </Button>
        </>
      )}
    </header>
  );
}

import { Hash } from "lucide-react";
import { roomPath } from "@/lib/route.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LoadError } from "./load-error.tsx";

// #757: an agent's Room may say it is suspended there.
type Rooms = { rooms: Array<{ id: string; name: string; suspended?: true }>; otherRooms: number };

/** "1 other Room you're not in", "3 other Rooms you're not in": what Used by counts without naming. */
const othersText = (count: number) => `${count} other ${count === 1 ? "Room" : "Rooms"} you're not in`;

/** How many Rooms a Used by holds, named or counted; `null` until read. */
export const roomCount = (rooms: Rooms | null) => (rooms === null ? null : rooms.rooms.length + rooms.otherRooms);

/**
 * #429: the Used by of an agent or a Collection: the Rooms the person is a member of, by name, each opening the Room,
 * and how many others there are, which the person learns only as a number (#17).
 */
export function RoomsUsedBy({
  rooms,
  error,
  pending,
  onRetry,
  label,
  empty,
  onOpenRoom,
}: {
  rooms: Rooms | null;
  error: string | null;
  pending: boolean;
  onRetry: () => void | Promise<void>;
  /** The list's accessible name, as "Rooms with this agent". */
  label: string;
  /** What an empty list says; `null` when something else is shown in its place (#758: a Collection's agents). */
  empty: { title: string; description: string } | null;
  onOpenRoom: (roomId: string) => void;
}) {
  return (
    <>
      {error !== null && <LoadError message={error} pending={pending} onRetry={onRetry} />}
      {roomCount(rooms) === 0 && empty !== null && <LibraryEmpty title={empty.title} description={empty.description} />}
      {rooms !== null && rooms.rooms.length > 0 && (
        <ul aria-label={label} className="flex flex-col border-t border-border">
          {rooms.rooms.map((room) => (
            <li key={room.id} className="flex min-h-14 items-center border-b border-border px-4 text-sm">
              <a
                href={roomPath(room.id)}
                onClick={(event) => {
                  event.preventDefault();
                  onOpenRoom(room.id);
                }}
                className="flex items-center gap-3 font-medium hover:underline"
              >
                <Hash aria-hidden className="size-4 text-muted-foreground" />
                {room.name}
                {room.suspended && <span className="text-muted-foreground"> · suspended</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
      {rooms !== null && rooms.otherRooms > 0 && (
        <p className="text-sm text-muted-foreground">{othersText(rooms.otherRooms)}</p>
      )}
    </>
  );
}

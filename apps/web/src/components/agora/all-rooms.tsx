import type { AccessLogResponse, AllRoomsResponse } from "@agora/contracts";
import { ChevronRight, Eye, Hash } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchAccessLog, fetchAllRooms } from "@/lib/api.ts";
import { formatDate, formatTime } from "@/lib/date-format.ts";
import { roomPath } from "@/lib/route.ts";
import { Avatar } from "./avatar.tsx";
import { FilterSelect } from "./filter-select.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpenRoom: (roomId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Entry = AccessLogResponse["entries"][number];
type Filter = { roomId?: string; userId?: string };
type Loaded<T> = { kind: "loading" } | { kind: "loaded"; value: T } | { kind: "failed"; message: string };

const ALL = "all";

const openedAt = (iso: string) => `${formatDate(new Date(iso))} · ${formatTime(new Date(iso))}`;

/** The columns of each table, header and rows alike, with the widths of the design. */
const COLUMNS_ROOMS = "grid grid-cols-[minmax(0,1fr)_280px_96px_16px] items-center gap-4 px-3";
const COLUMNS_LOG = "grid grid-cols-[minmax(0,1fr)_240px_200px] items-center gap-4 px-3";

/**
 * Manage → All rooms (pen.dev, #21: Manage / All rooms): every Room of the workspace, with its admins, how many members
 * and the badge on the ones the Owner is in; a Room opens from its row, read-only when the Owner is not a member. The
 * "Access log" tab lists each opening of a Room by an Owner who was not in it, filtered by Room and by Owner. Only
 * Owners reach it; the API refuses anyone else, and the screen shows the refusal.
 */
export function AllRooms({ client, workspaceName, failureText, onSignedOut, onOpenRoom, banner }: Props) {
  const [tab, setTab] = useState<"rooms" | "access-log">("rooms");
  const [rooms, setRooms] = useState<Loaded<AllRoomsResponse["rooms"]>>({ kind: "loading" });
  const [filter, setFilter] = useState<Filter>({});
  const [log, setLog] = useState<Loaded<Entry[]> | null>(null);
  // The Owners the filter offers: every one the API names, not only those of the entries shown.
  const [owners, setOwners] = useState<Array<{ value: string; name: string }>>([]);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAllRooms(client, signal), [client]),
    (result) => {
      if (result.ok) setRooms({ kind: "loaded", value: result.value.rooms });
      else if (result.failure === "unauthenticated") onSignedOut();
      else
        setRooms({
          kind: "failed",
          message: result.failure === "refused" ? result.message : failureText(result.failure),
        });
    },
  );
  const logReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAccessLog(client, filter, signal), [client, filter]),
    (result) => {
      if (result.ok) {
        setLog({ kind: "loaded", value: result.value.entries });
        setOwners(result.value.owners.map((owner) => ({ value: owner.userId, name: owner.name })));
      } else if (result.failure === "unauthenticated") onSignedOut();
      else
        setLog({
          kind: "failed",
          message: result.failure === "refused" ? result.message : failureText(result.failure),
        });
    },
    tab === "access-log",
    () => setLog({ kind: "loading" }),
  );

  const open = (roomId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    // A plain click stays in the page; a click with a modifier opens a new tab, as any link.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpenRoom(roomId);
  };
  const roomOptions = [
    { value: ALL, name: "All rooms" },
    ...(rooms.kind === "loaded" ? rooms.value.map((room) => ({ value: room.id, name: room.name })) : []),
  ];

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="All rooms"
          description={`Every Room in ${workspaceName}. Opening a Room you're not in is recorded in the Access log.`}
        />
        {banner}
        {rooms.kind === "failed" ? (
          <LibraryListContent noun="Rooms" error={rooms.message} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <Tabs value={tab} onValueChange={(value) => setTab(value === "access-log" ? "access-log" : "rooms")}>
            <TabsList>
              <TabsTrigger value="rooms">Rooms</TabsTrigger>
              <TabsTrigger value="access-log">Access log</TabsTrigger>
            </TabsList>
            <TabsContent value="rooms" className="flex flex-col gap-3 pt-4">
              <h2 className="flex gap-2 text-sm font-semibold">
                Rooms
                {rooms.kind === "loaded" && (
                  <span className="font-normal text-muted-foreground">{rooms.value.length}</span>
                )}
              </h2>
              {rooms.kind === "loading" && (
                <LibraryListContent noun="Rooms" error={null} pending={false} onRetry={() => undefined} />
              )}
              {rooms.kind === "loaded" && (
                <div className="flex flex-col gap-1 rounded-xl border border-border py-2">
                  <div aria-hidden className={`${COLUMNS_ROOMS} h-9 text-xs text-muted-foreground`}>
                    <span>Room</span>
                    <span>Admins</span>
                    <span>Members</span>
                  </div>
                  <ul aria-label="Rooms of the workspace" className="flex flex-col px-1">
                    {rooms.value.map((room) => (
                      <li key={room.id}>
                        <a
                          href={roomPath(room.id)}
                          onClick={open(room.id)}
                          // #433: the one state of a Library row: muted/50 on hover, the ring on focus.
                          className={`${COLUMNS_ROOMS} h-11 rounded-md text-13 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-ring`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate font-medium">{room.name}</span>
                            {room.isMember && <Badge variant="secondary">Member</Badge>}
                          </span>
                          <span className="truncate">{room.admins.map((admin) => admin.name).join(", ")}</span>
                          <span>{room.memberCount}</span>
                          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </TabsContent>
            <TabsContent value="access-log" className="flex flex-col gap-3 pt-4">
              <LibraryFilters>
                <FilterSelect
                  label="Room"
                  value={filter.roomId ?? ALL}
                  options={roomOptions}
                  onChange={(value) => setFilter((was) => ({ ...was, roomId: value === ALL ? undefined : value }))}
                />
                <FilterSelect
                  label="Owner"
                  value={filter.userId ?? ALL}
                  options={[{ value: ALL, name: "All Owners" }, ...owners]}
                  onChange={(value) => setFilter((was) => ({ ...was, userId: value === ALL ? undefined : value }))}
                />
              </LibraryFilters>
              {(log === null || log.kind !== "loaded") && (
                <LibraryListContent
                  noun="the Access log"
                  error={log?.kind === "failed" ? log.message : null}
                  pending={logReading.pending}
                  onRetry={logReading.retry}
                />
              )}
              {log?.kind === "loaded" && log.value.length === 0 && (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-border py-12 text-sm text-muted-foreground">
                  <Eye aria-hidden className="size-5" />
                  No Owner has opened a Room they're not in yet.
                </div>
              )}
              {log?.kind === "loaded" && log.value.length > 0 && (
                <div className="flex flex-col gap-1 rounded-xl border border-border py-2">
                  <div aria-hidden className={`${COLUMNS_LOG} h-9 text-xs text-muted-foreground`}>
                    <span>Owner</span>
                    <span>Room</span>
                    <span>Opened</span>
                  </div>
                  <ul aria-label="Access log" className="flex flex-col px-1">
                    {log.value.map((entry) => (
                      <li
                        key={`${entry.userId}:${entry.roomId}:${entry.openedAt}`}
                        className={`${COLUMNS_LOG} h-14 text-13`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Avatar kind="person" name={entry.ownerName} />
                          <span className="truncate font-medium">{entry.ownerName}</span>
                        </span>
                        <span className="flex min-w-0 items-center gap-2">
                          <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate">{entry.roomName}</span>
                        </span>
                        <time dateTime={entry.openedAt} className="text-muted-foreground">
                          {openedAt(entry.openedAt)}
                        </time>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}

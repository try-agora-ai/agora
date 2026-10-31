import type { AccessLogResponse, AllRoomsResponse } from "@agora/contracts";
import { ChevronRight, Eye, Hash } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { useRoomChange } from "@/hooks/use-room-change.ts";
import { type ApiClient, type ApiFailure, archiveRoom, fetchAccessLog, fetchAllRooms } from "@/lib/api.ts";
import { formatDate, formatTime } from "@/lib/date-format.ts";
import { roomPath } from "@/lib/route.ts";
import { Avatar } from "./avatar.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FilterSelect } from "./filter-select.tsx";
import { LibraryFilterRow } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpenRoom: (roomId: string) => void;
  /** #441: the Owner archived a Room here; Work moves it to Archived if the Owner is in it. */
  onArchived: (room: { id: string; name: string }) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Entry = AccessLogResponse["entries"][number];
type Room = AllRoomsResponse["rooms"][number];
type Filter = { roomId?: string; userId?: string };
type Loaded<T> = { kind: "loading" } | { kind: "loaded"; value: T } | { kind: "failed"; message: string };

const ALL = "all";

const openedAt = (iso: string) => `${formatDate(new Date(iso))} · ${formatTime(new Date(iso))}`;

/** The columns of the Access log, header and rows alike, with the widths of the design. */
// #478: below the breakpoint the Access log's columns stack.
const COLUMNS_LOG = "grid grid-cols-1 items-center gap-1 px-3 md:grid-cols-[minmax(0,1fr)_240px_200px] md:gap-4";

/**
 * Manage → All rooms (pen.dev, #21: Manage / All rooms): every Room of the workspace, with its admins, how many members
 * and the badge on the ones the Owner is in; a Room opens from its row, read-only when the Owner is not a member. The
 * "Access log" tab lists each opening of a Room by an Owner who was not in it, filtered by Room and by Owner. Only
 * Owners reach it; the API refuses anyone else, and the screen shows the refusal.
 */
export function AllRooms({ client, workspaceName, failureText, onSignedOut, onOpenRoom, onArchived, banner }: Props) {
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

  // #441: the Room the Owner is archiving, confirmed first, and the ones archived here since the list was read.
  const [menu, setMenu] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<{ room: Room; busy: boolean; error: string | null } | null>(null);
  const [archivedHere, setArchivedHere] = useState(() => new Set<string>());
  const send = useRoomChange(failureText, onSignedOut);

  async function archive(room: Room) {
    setArchiving({ room, busy: true, error: null });
    const answer = await send(room.id, (eventId) => archiveRoom(client, room.id, { eventId }));
    if (!answer.ok) return setArchiving({ room, busy: false, error: answer.message });
    setArchiving(null);
    setArchivedHere((ids) => new Set(ids).add(room.id));
    if (room.isMember) onArchived(room);
  }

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
    // #433: the top, the side and the width of Library's pages (agent-catalog.tsx): 920 px in the middle, 28 px apart.
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-[max(1.75rem,calc((100%-57.5rem)/2))] pt-12 pb-8">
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
            <TabsTrigger className="text-muted-foreground" value="rooms">
              Rooms
            </TabsTrigger>
            <TabsTrigger className="text-muted-foreground" value="access-log">
              Access log
            </TabsTrigger>
          </TabsList>
          <TabsContent value="rooms" className="flex flex-col gap-3 pt-4">
            <h2 className="flex gap-2 text-sm font-semibold">
              Rooms
              {rooms.kind === "loaded" && (
                <span className="font-normal text-muted-foreground">{rooms.value.length}</span>
              )}
            </h2>
            {rooms.kind === "loading" && (
              <LibraryListContent noun="Rooms" error={null} pending={reading.pending} onRetry={reading.retry} />
            )}
            {rooms.kind === "loaded" && (
              <div className="flex flex-col gap-1 rounded-xl border border-border py-2">
                {/* The columns of the rows: #441, the last one for the row menu. */}
                <div
                  aria-hidden
                  className="grid h-9 grid-cols-[minmax(0,1fr)_280px_96px_16px_28px] items-center gap-4 px-3 text-xs text-muted-foreground max-md:hidden"
                >
                  <span>Room</span>
                  <span>Admins</span>
                  <span>Members</span>
                </div>
                <ul aria-label="Rooms of the workspace" className="flex flex-col px-1">
                  {rooms.value
                    .map((room) => ({ ...room, archived: room.archived || archivedHere.has(room.id) }))
                    .map((room) => (
                      <li
                        key={room.id}
                        className="grid grid-cols-[minmax(0,1fr)_28px] items-center gap-4 rounded-md pr-3 hover:bg-muted/50 md:grid-cols-[minmax(0,1fr)_280px_96px_16px_28px]"
                      >
                        <a
                          href={roomPath(room.id)}
                          onClick={open(room.id)}
                          // #433: the one state of a Library row, muted/50 on hover and the ring on focus, with the columns
                          // of the header; #441: the menu sits outside the link, in the last one. #478: below the
                          // breakpoint the admins and the members wrap under the name, each with its column's name.
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-2 pl-3 text-13 focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-ring max-md:[&>:first-child]:basis-full max-md:[&>:last-child]:hidden max-md:[&>[data-label]]:before:mr-1 max-md:[&>[data-label]]:before:text-muted-foreground max-md:[&>[data-label]]:before:content-[attr(data-label)] md:col-span-4 md:grid md:h-11 md:grid-cols-subgrid md:gap-4 md:py-0"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Hash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate font-medium">{room.name}</span>
                            {room.isMember && <Badge variant="secondary">Member</Badge>}
                            {room.archived && <Badge variant="outline">Archived</Badge>}
                          </span>
                          <span data-label="Admins" className="truncate">
                            {room.admins.map((admin) => admin.name).join(", ")}
                          </span>
                          <span data-label="Members">{room.memberCount}</span>
                          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                        </a>
                        {/* #711: neither an archived Room nor the General is archived. */}
                        {!room.archived && !room.isDefault && (
                          <RowMenu
                            label={room.name}
                            open={menu === room.id}
                            onOpenChange={(next) => setMenu(next ? room.id : null)}
                            busy={false}
                          >
                            <DropdownMenuItem onSelect={() => setArchiving({ room, busy: false, error: null })}>
                              Archive
                            </DropdownMenuItem>
                          </RowMenu>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {archiving && (
              <ConfirmDialog
                open
                onClose={() => setArchiving(null)}
                title={`Archive ${archiving.room.name}?`}
                description={`${archiving.room.name} becomes read-only and moves to Archived for everyone in it. Queued runs, runs in progress and pending approvals are canceled. An admin can restore it, and nothing is deleted.`}
                confirmLabel="Archive"
                submittingLabel="Archiving…"
                submittingText={`Archiving ${archiving.room.name}…`}
                onConfirm={() => void archive(archiving.room)}
                submitting={archiving.busy}
                submitError={archiving.error}
              />
            )}
          </TabsContent>
          <TabsContent value="access-log" className="flex flex-col gap-3 pt-4">
            <LibraryFilterRow>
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
            </LibraryFilterRow>
            {log?.kind !== "loaded" && (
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
                <div aria-hidden className={`${COLUMNS_LOG} h-9 text-xs text-muted-foreground max-md:hidden`}>
                  <span>Owner</span>
                  <span>Room</span>
                  <span>Opened</span>
                </div>
                <ul aria-label="Access log" className="flex flex-col px-1">
                  {log.value.map((entry) => (
                    <li
                      key={`${entry.userId}:${entry.roomId}:${entry.openedAt}`}
                      className={`${COLUMNS_LOG} py-2 text-13 md:h-14 md:py-0`}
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
  );
}

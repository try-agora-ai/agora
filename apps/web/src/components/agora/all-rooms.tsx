import type { AccessLogResponse, AllRoomsResponse } from "@agora/contracts";
import { ChevronDown, ChevronRight, Eye, Hash } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type ApiClient, type ApiFailure, fetchAccessLog, fetchAllRooms } from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { PersonAvatar } from "./person-avatar.tsx";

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
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const TIME = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** pen.dev, Manage / All rooms / Access log: "Oct 16, 2026 · 10:42", in the person's time zone. */
const openedAt = (iso: string) => `${DAY.format(new Date(iso))} · ${TIME.format(new Date(iso))}`;

/** The columns of each table, header and rows alike, with the widths of the design. */
const COLUMNS_ROOMS = "grid grid-cols-[minmax(0,1fr)_280px_96px_16px] items-center gap-4 px-3";
const COLUMNS_LOG = "grid grid-cols-[minmax(0,1fr)_240px_200px] items-center gap-4 px-3";

/** pen.dev: Controls / Select (State=Default|Open), a menu of options with the chosen one checked. */
function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; name: string }>;
  onChange: (value: string) => void;
}) {
  const chosen = options.find((option) => option.value === value)?.name ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          aria-label={`${label}: ${chosen}`}
          className="h-9 w-50 justify-between px-3 font-normal data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring"
        >
          <span className="truncate">{chosen}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-50">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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
  // The Owners the filter offers: those of the whole log, read without a filter.
  const [owners, setOwners] = useState<Array<{ value: string; name: string }>>([]);

  useEffect(() => {
    let current = true;
    void fetchAllRooms(client).then((result) => {
      if (!current) return;
      if (result.ok) setRooms({ kind: "loaded", value: result.value.rooms });
      else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "refused") setRooms({ kind: "failed", message: result.message });
      else setRooms({ kind: "failed", message: failureText(result.failure) });
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut]);

  useEffect(() => {
    if (tab !== "access-log") return;
    let current = true;
    setLog({ kind: "loading" });
    void fetchAccessLog(client, filter).then((result) => {
      if (!current) return;
      if (result.ok) {
        setLog({ kind: "loaded", value: result.value.entries });
        if (filter.roomId === undefined && filter.userId === undefined) {
          const byId = new Map(result.value.entries.map((entry) => [entry.userId, entry.ownerName]));
          setOwners([...byId].map(([value, name]) => ({ value, name })));
        }
      } else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "refused") setLog({ kind: "failed", message: result.message });
      else setLog({ kind: "failed", message: failureText(result.failure) });
    });
    return () => {
      current = false;
    };
  }, [client, tab, filter, failureText, onSignedOut]);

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
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-12 pt-12 pb-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-[26px] leading-9 font-semibold">All rooms</h1>
        <p className="text-sm text-muted-foreground">
          {`Every Room in ${workspaceName}. Opening a Room you're not in is recorded in the Access log.`}
        </p>
      </header>
      {banner}
      {rooms.kind === "failed" ? (
        <p role="alert" className="text-sm">
          {rooms.message}
        </p>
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
            {rooms.kind === "loading" && <Skeleton className="h-44" />}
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
                        className={`${COLUMNS_ROOMS} h-11 rounded-md text-[13px] hover:bg-muted focus-visible:bg-muted focus-visible:outline-none`}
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
            <div className="flex gap-2">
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
            </div>
            {(log === null || log.kind === "loading") && <Skeleton className="h-44" />}
            {log?.kind === "failed" && (
              <p role="alert" className="text-sm">
                {log.message}
              </p>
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
                      className={`${COLUMNS_LOG} h-14 text-[13px]`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <PersonAvatar name={entry.ownerName} />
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

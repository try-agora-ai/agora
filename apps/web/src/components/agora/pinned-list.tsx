import type { DirectMessageSummary } from "@agora/contracts";
import { Hash, MessageCircle } from "lucide-react";
import { useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar";
import type { Pins } from "@/hooks/use-pinned-rooms.ts";
import type { ListedRoom } from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { Avatar } from "./avatar.tsx";
import { Item } from "./item.tsx";
import { RowMenu } from "./row-menu.tsx";

type MenuProps = {
  id: string;
  label: string;
  pins: Pins;
};

/** #1234: the "…" over the end of a Room's or direct message's row, with "Pin to top" or, pinned, "Unpin". */
export function PinMenu({ id, label, pins }: MenuProps) {
  const [open, setOpen] = useState(false);
  const pinned = pins.has(id);
  return (
    // Shown with the row, and always on a touch screen, which has no hover; as the personal chat's history does (#801).
    <div className="absolute top-1 right-1 opacity-0 group-hover/menu-item:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100 [@media(pointer:coarse)]:opacity-100">
      <RowMenu label={label} open={open} onOpenChange={setOpen} busy={false} contentClassName="w-40">
        <DropdownMenuItem onSelect={() => (pinned ? pins.unpin(id) : pins.pin(id))}>
          {pinned ? "Unpin" : "Pin to top"}
        </DropdownMenuItem>
      </RowMenu>
    </div>
  );
}

type Entry =
  | { kind: "room"; id: string; room: ListedRoom }
  | { kind: "direct"; id: string; direct: DirectMessageSummary };

type Props = {
  /** The pinned ids, in the order they were pinned. */
  ids: readonly string[];
  pins: Pins;
  /** The person's Rooms, not archived; `null` while they load. */
  rooms: ListedRoom[] | null;
  /** The person's direct messages; `null` while they load. */
  directMessages: DirectMessageSummary[] | null;
  selectedId: string | null;
  onOpen: (id: string) => void;
};

/**
 * #1234: "Pinned", above the Rooms: the Rooms and direct messages the person pinned, with the same marks and counts as
 * in their own sections. A pinned id the lists no longer carry (archived, left, not seen any more) is not drawn; with
 * nothing to draw, the section is not there.
 */
export function PinnedList({ ids, pins, rooms, directMessages, selectedId, onOpen }: Props) {
  const roomsById = new Map(rooms?.map((room) => [room.id, room]));
  const directById = new Map(directMessages?.map((each) => [each.id, each]));
  const shown = ids.flatMap((id): Entry[] => {
    const room = roomsById.get(id);
    if (room !== undefined) return [{ kind: "room", id, room }];
    const direct = directById.get(id);
    return direct === undefined ? [] : [{ kind: "direct", id, direct }];
  });
  if (shown.length === 0) return null;
  return (
    <SidebarGroup className="gap-1 p-0 pb-4">
      <SidebarGroupLabel
        id="pinned-label"
        className="h-auto px-2 text-xs leading-normal font-normal text-sidebar-foreground"
      >
        Pinned
      </SidebarGroupLabel>
      <SidebarMenu aria-labelledby="pinned-label" className="gap-1">
        {shown.map((entry) => {
          const { id } = entry;
          if (entry.kind === "room") {
            const { room } = entry;
            return (
              <Item
                key={id}
                state={id === selectedId ? "active" : "default"}
                icon={Hash}
                label={room.name}
                href={roomPath(id)}
                onOpen={() => onOpen(id)}
                working={room.access === "member" && room.agentWorking}
                mentioned={room.mentioned}
                approval={room.access === "member" && (room.pendingApprovals ?? 0) > 0}
                noAccess={room.access === "suspended"}
                actionRoom
              >
                <PinMenu id={id} label={room.name} pins={pins} />
              </Item>
            );
          }
          const each = entry.direct;
          return (
            <Item
              key={id}
              state={id === selectedId ? "active" : undefined}
              icon={MessageCircle}
              face={
                <Avatar
                  kind="person"
                  name={each.with.name}
                  photo={{ userId: each.with.id, version: each.with.photoVersion }}
                  className="size-5"
                />
              }
              label={each.with.name}
              href={roomPath(id)}
              onOpen={() => onOpen(id)}
              count={each.unread}
              actionRoom
            >
              <PinMenu id={id} label={each.with.name} pins={pins} />
            </Item>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

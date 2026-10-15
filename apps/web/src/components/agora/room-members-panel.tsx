import type { RoomResponse } from "@agora/contracts";
import { Ellipsis, UserPlus, Users, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PersonAvatar } from "./person-avatar.tsx";

type Member = RoomResponse["members"][number];
export type MemberAction = "make-admin" | "remove-admin-role" | "remove" | "leave";

type Props = {
  members: Member[];
  userId: string;
  /** Whether the person is an admin of the Room: only then are Add people and the admin actions shown. */
  isAdmin: boolean;
  /** The userId of the row whose action is on its way. */
  busy: string | null;
  /** Why the last action was refused. */
  error: string | null;
  onAddPeople: () => void;
  onAction: (action: MemberAction, member: Member) => void;
  onClose: () => void;
};

const LABELS: Record<MemberAction, string> = {
  "make-admin": "Make admin",
  "remove-admin-role": "Remove admin role",
  remove: "Remove from Room",
  leave: "Leave Room",
};

/**
 * What a person may do on a row (#14). An admin: "Make admin" on a member, "Remove admin role" on any admin,
 * themself included, and "Remove from Room" on anyone else. Everyone: "Leave Room" on their own row. The API
 * decides again; the Room never ends without an admin, and the refusal says so.
 */
function actionsFor(member: Member, userId: string, isAdmin: boolean): MemberAction[] {
  const own = member.userId === userId;
  if (!isAdmin) return own ? ["leave"] : [];
  return [member.role === "member" ? "make-admin" : "remove-admin-role", own ? "leave" : "remove"];
}

/**
 * The Members panel of a Room: part of the layout, beside the conversation, not an overlay (docs/DESIGN.md). Its
 * header follows Work / Side panel header (Active=Members), and each row Agents / Mention option; the panel itself
 * has no approved screen yet (#123).
 */
export function RoomMembersPanel({ members, userId, isAdmin, busy, error, onAddPeople, onAction, onClose }: Props) {
  return (
    <aside aria-label="Members" className="flex h-svh w-86 shrink-0 flex-col gap-4 border-l border-border p-4">
      <header className="flex h-13 shrink-0 items-center gap-2">
        <p className="flex h-9 items-center gap-2 rounded-lg bg-muted px-2 text-sm leading-[21px]">
          <Users aria-hidden className="size-[18px]" />
          Members
        </p>
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close members" className="text-foreground">
          <XIcon className="size-[18px]" />
        </Button>
      </header>
      {isAdmin && (
        <Button variant="outline" onClick={onAddPeople} className="self-start">
          <UserPlus aria-hidden />
          Add people
        </Button>
      )}
      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
        {members.map((member) => {
          const name = member.userId === userId ? `${member.name} (you)` : member.name;
          const actions = actionsFor(member, userId, isAdmin);
          return (
            <li key={member.userId} aria-label={name} className="flex h-13 items-center gap-3 rounded-lg px-3 py-2">
              <PersonAvatar name={member.name} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm leading-[21px] font-medium">{name}</span>
                <span className="text-xs leading-[18px] text-muted-foreground">
                  {member.role === "admin" ? "Admin" : "Member"}
                </span>
              </span>
              {actions.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Actions for ${name}`}
                      disabled={busy === member.userId}
                      className="text-foreground"
                    >
                      <Ellipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      {actions.map((action) => (
                        <DropdownMenuItem
                          key={action}
                          variant={action === "remove" || action === "leave" ? "destructive" : "default"}
                          onSelect={() => onAction(action, member)}
                        >
                          {LABELS[action]}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

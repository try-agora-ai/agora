import type { RoomResponse } from "@agora/contracts";
import { Bot, Eye, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentRow } from "./agent-row.tsx";
import { type MemberAction, MemberRow, type MemberRowItem } from "./member-row.tsx";
import { Notice } from "./notice.tsx";
import { SidePanelHeader } from "./side-panel-header.tsx";

type Member = RoomResponse["members"][number];
type Agent = RoomResponse["agents"][number];

type Props = {
  roomName: string;
  members: Member[];
  /** Who has the Room open now (#15), the person included. */
  present: ReadonlySet<string>;
  userId: string;
  /** Whether the person is an admin of the Room: only then are Add people and the admin actions shown. */
  isAdmin: boolean;
  /** The userId of the row whose action is on its way. */
  busy: string | null;
  /** Why the last change of role failed. */
  error: string | null;
  onAddPeople: () => void;
  onAction: (action: MemberAction, member: Member) => void;
  onClose: () => void;
  /** The agents in the Room (#17), an archived one included. */
  agents: Agent[];
  /** The agentId whose removal is on its way. */
  busyAgent: string | null;
  onAddAgent: () => void;
  onRemoveAgent: (agent: Agent) => void;
};

/**
 * What a person may do on a row (#14). An admin: "Make admin" on a member, "Remove admin role" on any admin,
 * themself included, and "Remove from Room" on anyone else. Everyone: "Leave Room" on their own row. The only admin
 * sees their role and their leaving turned off, with the reason (#138); the API decides again, and a refusal in a
 * race with another admin still shows. #310: on a suspended member, an admin may only remove them (design/299-room-access,
 * decision 6); their role waits for their return.
 */
function itemsFor(member: Member, userId: string, isAdmin: boolean, onlyAdmin: boolean, roomName: string) {
  const own = member.userId === userId;
  if (member.status === "suspended") return isAdmin && !own ? [{ action: "remove" as const }] : [];
  if (!isAdmin) return own ? [{ action: "leave" as const }] : [];
  const lastAdmin = onlyAdmin && member.role === "admin";
  const items: MemberRowItem[] = [
    member.role === "member"
      ? { action: "make-admin" }
      : lastAdmin
        ? {
            action: "remove-admin-role",
            unavailable: `${roomName} needs at least one admin. Make someone else an admin first.`,
          }
        : { action: "remove-admin-role" },
  ];
  if (!own) items.push({ action: "remove" });
  else if (lastAdmin) items.push({ action: "leave", unavailable: `You're the only admin of ${roomName}.` });
  else items.push({ action: "leave" });
  return items;
}

/**
 * The Members panel of a Room (pen.dev, #138: Room / Members): part of the layout, beside the conversation, not an
 * overlay (docs/DESIGN.md). Work / Side panel header, the notice that Owners can read the Room (#21), Add people for an
 * admin, the failure of a change of role in a Feedback / Notice, and a Room / Member row per person.
 */
export function RoomMembersPanel({
  roomName,
  members,
  present,
  userId,
  isAdmin,
  busy,
  error,
  onAddPeople,
  onAction,
  onClose,
  agents,
  busyAgent,
  onAddAgent,
  onRemoveAgent,
}: Props) {
  // #3, P8: a suspended admin cannot take over, and the API counts only the active ones.
  const onlyAdmin = members.filter((member) => member.role === "admin" && member.status === "active").length === 1;
  return (
    <aside aria-label="Members" className="flex h-svh w-86 shrink-0 flex-col gap-4 border-l border-border p-4">
      <SidePanelHeader active="members" onClose={onClose} />
      {/* #21: every member knows the access exists; never who opened the Room, nor when. */}
      <Notice variant="info" label="Room access" icon={Eye}>
        Workspace Owners can read this conversation.
      </Notice>
      {isAdmin && (
        <Button variant="outline" onClick={onAddPeople} className="self-start">
          <UserPlus aria-hidden />
          Add people
        </Button>
      )}
      {error !== null && <Notice>{error}</Notice>}
      <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
        {members.map((member) => (
          <MemberRow
            key={member.userId}
            name={member.userId === userId ? `${member.name} (you)` : member.name}
            role={member.role}
            state={member.status === "suspended" ? "suspended" : "default"}
            presence={present.has(member.userId) ? "online" : "none"}
            items={itemsFor(member, userId, isAdmin, onlyAdmin, roomName)}
            busy={busy === member.userId}
            onAction={(action) => onAction(action, member)}
          />
        ))}
      </ul>
      {/* pen.dev, Room / Members / Agents, admin view (#17): the agents under a heading of their own. */}
      <section aria-labelledby="room-agents-heading" className="flex min-h-0 flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 id="room-agents-heading" className="flex-1 text-xs leading-normal font-medium text-muted-foreground">
            Agents
          </h2>
          {isAdmin && (
            <Button variant="outline" onClick={onAddAgent}>
              <Bot aria-hidden />
              Add agent
            </Button>
          )}
        </div>
        {agents.length === 0 ? (
          <p className="px-3 text-xs leading-normal text-muted-foreground">
            No agents yet. Add one to make it available to mention.
          </p>
        ) : (
          <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
            {agents.map((agent) => (
              <AgentRow
                key={agent.agentId}
                name={agent.name}
                archived={agent.archived}
                canRemove={isAdmin}
                busy={busyAgent === agent.agentId}
                onRemove={() => onRemoveAgent(agent)}
              />
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

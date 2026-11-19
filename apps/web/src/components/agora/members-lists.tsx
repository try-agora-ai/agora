import { Bot, BotOff, CircleX, LogOut, RefreshCw, ShieldMinus, ShieldPlus, UserCog, UserMinus } from "lucide-react";
import type { ReactNode } from "react";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import type { Confirmation, Invite, Person } from "@/lib/use-members.ts";
import { cn } from "@/lib/utils.ts";
import { InviteRow } from "./invite-row.tsx";
import { MenuItem } from "./menu-item.tsx";
import { PEOPLE_COLUMNS, PersonRow } from "./person-row.tsx";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// ADR-0026: an invite lasts 7 days from when it was last sent, so that moment is its expiry less 7 days.
const INVITE_DAYS = 7;

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

function ago(time: number, now: number) {
  const elapsed = now - time;
  if (elapsed < HOUR) return "just now";
  if (elapsed < DAY) return `${count(Math.floor(elapsed / HOUR), "hour")} ago`;
  return `${count(Math.floor(elapsed / DAY), "day")} ago`;
}

/** A titled list in a bordered box, with the column names above the rows (pen.dev: `members.pen`). */
function Section({
  title,
  columns,
  size,
  children,
}: {
  title: string;
  columns: [string, string, string];
  size: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">
        {title} <span className="ml-1 font-normal text-muted-foreground">{size}</span>
      </h2>
      <div data-reflow="people" className="rounded-xl border border-border p-1">
        <div aria-hidden className={cn(PEOPLE_COLUMNS, "h-9 px-3 text-xs leading-normal text-muted-foreground")}>
          {columns.map((column) => (
            <span key={column}>{column}</span>
          ))}
        </div>
        <ul aria-label={title}>{children}</ul>
      </div>
    </section>
  );
}

type PeopleProps = {
  people: Person[];
  /** #433: who the search shows; the rules (the last Owner) still count everyone. */
  shown: (person: Person) => boolean;
  /** The signed-in person, whose row says "(you)" and offers Leave workspace. */
  userId: string;
  /** ADR-0107: an Owner changes roles; a Manager only removes a member. */
  viewerRole: Person["role"];
  workspaceName: string;
  /** The id of the row whose change is on its way. */
  busy: string | null;
  onAsk: (confirmation: Confirmation) => void;
  onAllowAgents: (person: Person, allowed: boolean) => void;
};

/** The people of the workspace, each with the menu of what the viewer may do to them. */
export function PeopleList({
  people,
  shown,
  userId,
  viewerRole,
  workspaceName,
  busy,
  onAsk,
  onAllowAgents,
}: PeopleProps) {
  const lastOwner = people.filter((person) => person.role === "owner").length <= 1;
  const remove = (person: Person) => (
    <MenuItem
      icon={UserMinus}
      label="Remove from workspace"
      destructive
      onSelect={() => onAsk({ kind: "remove", person })}
    />
  );

  function menu(person: Person) {
    // ADR-0107: a Manager removes members and nobody else, and changes no role.
    if (viewerRole !== "owner") return person.role === "member" ? remove(person) : null;
    const needsOwner = lastOwner
      ? `${workspaceName} needs at least one Owner. Make someone else an Owner first.`
      : undefined;
    if (person.role === "owner") {
      return (
        <>
          <MenuItem
            icon={UserCog}
            label="Change to manager"
            unavailable={needsOwner}
            onSelect={() => onAsk({ kind: "change-to-manager", person })}
          />
          <MenuItem
            icon={ShieldMinus}
            label="Change to member"
            unavailable={needsOwner}
            onSelect={() => onAsk({ kind: "change-to-member", person })}
          />
          <DropdownMenuSeparator />
          {person.userId === userId ? (
            <MenuItem
              icon={LogOut}
              label="Leave workspace"
              destructive
              unavailable={lastOwner ? `You're the only Owner of ${workspaceName}.` : undefined}
              onSelect={() => onAsk({ kind: "leave", person })}
            />
          ) : (
            remove(person)
          )}
        </>
      );
    }
    return (
      <>
        <MenuItem icon={ShieldPlus} label="Make owner" onSelect={() => onAsk({ kind: "make-owner", person })} />
        {person.role === "manager" ? (
          <MenuItem
            icon={ShieldMinus}
            label="Change to member"
            onSelect={() => onAsk({ kind: "change-to-member", person })}
          />
        ) : (
          <MenuItem icon={UserCog} label="Make manager" onSelect={() => onAsk({ kind: "make-manager", person })} />
        )}
        {/* #1115: the menu changes the per-person permission; the badge shows the workspace's rule. */}
        {person.allowedToCreateAgents ? (
          <MenuItem icon={BotOff} label="Stop allowing creating agents" onSelect={() => onAllowAgents(person, false)} />
        ) : (
          <MenuItem icon={Bot} label="Allow creating agents" onSelect={() => onAllowAgents(person, true)} />
        )}
        <DropdownMenuSeparator />
        {remove(person)}
      </>
    );
  }

  return (
    <Section title="People" columns={["Name", "Role", "Agents"]} size={people.length}>
      {people.filter(shown).map((person) => (
        <PersonRow
          key={person.userId}
          name={person.userId === userId ? `${person.name} (you)` : person.name}
          email={person.email}
          photo={{ userId: person.userId, version: person.photoVersion }}
          role={person.role}
          canCreateAgents={person.canCreateAgents}
          busy={busy === person.userId}
          menu={menu(person)}
        />
      ))}
    </Section>
  );
}

type InvitesProps = {
  invites: Invite[];
  /** When this page resent each invite, by invite id: the row says who sent it again. */
  resentAt: Record<string, number>;
  userName: string;
  busy: string | null;
  onResend: (invite: Invite) => void;
  onAsk: (confirmation: Confirmation) => void;
};

/** The invites waiting for an answer, each with Resend and Revoke. */
export function PendingInvites({ invites, resentAt, userName, busy, onResend, onAsk }: InvitesProps) {
  const now = Date.now();
  return (
    <Section title="Pending invites" columns={["Email", "Role", "Status"]} size={invites.length}>
      {invites.map((invite) => {
        const expiresAt = Date.parse(invite.expiresAt);
        const resent = resentAt[invite.id];
        return (
          <InviteRow
            key={invite.id}
            email={invite.email}
            sent={
              resent === undefined
                ? `Invited by ${invite.inviterName} · ${ago(expiresAt - INVITE_DAYS * DAY, now)}`
                : `Sent again by ${userName} · ${ago(resent, now)}`
            }
            expiresIn={
              invite.status === "expired"
                ? null
                : `Expires in ${count(Math.max(1, Math.ceil((expiresAt - now) / DAY)), "day")}`
            }
            busy={busy === invite.id}
            menu={
              <>
                <MenuItem icon={RefreshCw} label="Resend invite" onSelect={() => onResend(invite)} />
                <DropdownMenuSeparator />
                <MenuItem
                  icon={CircleX}
                  label="Revoke invite"
                  destructive
                  onSelect={() => onAsk({ kind: "revoke", invite })}
                />
              </>
            }
          />
        );
      })}
    </Section>
  );
}

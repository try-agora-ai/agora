import type { MemberResponse, MembersResponse, MeResponse } from "@agora/contracts";
import { Bot, BotOff, CircleX, LogOut, RefreshCw, ShieldMinus, ShieldPlus, UserMinus, UserPlus } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/agora/confirm-dialog.tsx";
import { FormDialog } from "@/components/agora/form-dialog.tsx";
import { InviteLinkDialog } from "@/components/agora/invite-link-dialog.tsx";
import { type InviteOutcome, InvitePeopleDialog } from "@/components/agora/invite-people-dialog.tsx";
import { InviteRow } from "@/components/agora/invite-row.tsx";
import { MenuItem } from "@/components/agora/menu-item.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { PEOPLE_COLUMNS, PersonRow } from "@/components/agora/person-row.tsx";
import { WorkSidebar } from "@/components/agora/work-sidebar.tsx";
import { Button } from "@/components/ui/button";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  changeWorkspaceRole,
  fetchMembers,
  inviteEmail,
  type Refused,
  removeFromWorkspace,
  resendInvite,
  revokeInvite,
  setAgentPermission,
} from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";

type Person = MemberResponse;
type Invite = MembersResponse["invites"][number];

type Props = {
  client: ApiClient;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  onOpenWork: () => void;
  /** The person left the workspace or stopped being an Owner: who they are has to be read again. */
  onOwnAccessChanged: () => void;
};

// Figma: the AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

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

const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

/** A change asked from a row's menu that waits for a confirmation. */
type Confirmation =
  | { kind: "make-owner" | "change-to-member" | "remove" | "leave"; person: Person }
  | { kind: "revoke"; invite: Invite };

/**
 * pen.dev: Manage / Members (`members.pen`). The people of the workspace and the pending invites, with what an Owner
 * may do to each. Only Owners reach it (#123): the caller decides by the session's role, and the API refuses the rest.
 */
export function Members({
  client,
  user,
  workspace,
  failureText,
  onSignedOut,
  onSignOut,
  onOpenWork,
  onOwnAccessChanged,
}: Props) {
  const [members, setMembers] = useState<MembersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [resentAt, setResentAt] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [resentLink, setResentLink] = useState<{ email: string; link: string } | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await fetchMembers(client);
    if (result.ok) setMembers(result.value);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setError(failureText(result.failure));
  }, [client, failureText, onSignedOut]);

  useEffect(() => {
    void load();
  }, [load]);

  /** What a failed change says; `null` when there is nothing to show (signed out, or the list was read again). */
  function messageOf(result: Refused | { ok: false; failure: ApiFailure }) {
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    if (result.failure !== "refused") return failureText(result.failure);
    if (result.code === "not_found" || result.code === "invite_not_pending") {
      // Someone else changed it first: the list shows how things are now.
      void load();
      return null;
    }
    return result.message;
  }

  const replacePerson = (changed: Person) =>
    setMembers(
      (current) =>
        current && {
          ...current,
          members: current.members.map((person) => (person.userId === changed.userId ? changed : person)),
        },
    );

  /** A change that acts at once from the menu; a failure shows above the lists. */
  async function direct<T>(key: string, request: () => Promise<ApiResult<T> | Refused>, done: (value: T) => void) {
    setBusy(key);
    setError(null);
    const result = await request();
    setBusy(null);
    if (result.ok) done(result.value);
    else setError(messageOf(result));
  }

  const allowAgents = (person: Person, allowed: boolean) =>
    direct(person.userId, () => setAgentPermission(client, person.userId, allowed), replacePerson);

  const resend = (invite: Invite) =>
    direct(
      invite.id,
      () => resendInvite(client, invite.id),
      (sent) => {
        setResentAt((current) => ({ ...current, [invite.id]: Date.now() }));
        if (sent.link !== null) setResentLink({ email: sent.invite.email, link: sent.link });
        setMembers(
          (current) =>
            current && {
              ...current,
              invites: current.invites.map((other) => (other.id === invite.id ? sent.invite : other)),
            },
        );
      },
    );

  function ask(confirmation: Confirmation) {
    setSubmitError(null);
    setConfirming(confirmation);
  }

  async function confirm() {
    if (confirming === null) return;
    setSubmitting(true);
    setSubmitError(null);
    const target = confirming;
    const result =
      target.kind === "revoke"
        ? await revokeInvite(client, target.invite.id)
        : target.kind === "remove" || target.kind === "leave"
          ? await removeFromWorkspace(client, target.person.userId)
          : await changeWorkspaceRole(client, target.person.userId, target.kind === "make-owner" ? "owner" : "member");
    setSubmitting(false);
    if (!result.ok) {
      if (result.failure === "refused" && result.code === "last_owner" && target.kind !== "revoke") {
        setSubmitError(
          target.kind === "leave"
            ? `You're the only Owner of ${workspace.name}.`
            : `${workspace.name} needs at least one Owner, and ${firstName(target.person.name)} is the only one left.`,
        );
        return;
      }
      const message = messageOf(result);
      if (message === null) setConfirming(null);
      else setSubmitError(message);
      return;
    }
    setConfirming(null);
    if (target.kind === "leave" || (target.kind === "change-to-member" && target.person.userId === user.id)) {
      return onOwnAccessChanged();
    }
    if (target.kind === "revoke") {
      setMembers(
        (current) =>
          current && { ...current, invites: current.invites.filter((invite) => invite.id !== target.invite.id) },
      );
    } else if (target.kind === "remove") {
      setMembers(
        (current) =>
          current && {
            ...current,
            members: current.members.filter((person) => person.userId !== target.person.userId),
          },
      );
    } else if (result.value !== null) replacePerson(result.value);
  }

  async function invite(email: string): Promise<InviteOutcome> {
    const result = await inviteEmail(client, email);
    if (result.ok) {
      return result.value.link === null ? { kind: "sent" } : { kind: "not-emailed", link: result.value.link };
    }
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return { kind: "signed-out" };
    }
    return result.failure === "refused" && result.code === "already_a_member"
      ? { kind: "already-a-member" }
      : { kind: "failed" };
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  const owners = members?.members.filter((person) => person.role === "owner").length ?? 0;
  const lastOwner = owners <= 1;
  const now = Date.now();

  function personMenu(person: Person) {
    if (person.role === "owner") {
      return (
        <>
          <MenuItem
            icon={ShieldMinus}
            label="Change to member"
            unavailable={
              lastOwner ? `${workspace.name} needs at least one Owner. Make someone else an Owner first.` : undefined
            }
            onSelect={() => ask({ kind: "change-to-member", person })}
          />
          <DropdownMenuSeparator />
          {person.userId === user.id ? (
            <MenuItem
              icon={LogOut}
              label="Leave workspace"
              destructive
              unavailable={lastOwner ? `You're the only Owner of ${workspace.name}.` : undefined}
              onSelect={() => ask({ kind: "leave", person })}
            />
          ) : (
            <MenuItem
              icon={UserMinus}
              label="Remove from workspace"
              destructive
              onSelect={() => ask({ kind: "remove", person })}
            />
          )}
        </>
      );
    }
    return (
      <>
        <MenuItem icon={ShieldPlus} label="Make owner" onSelect={() => ask({ kind: "make-owner", person })} />
        {person.canCreateAgents ? (
          <MenuItem
            icon={BotOff}
            label="Stop allowing creating agents"
            onSelect={() => void allowAgents(person, false)}
          />
        ) : (
          <MenuItem icon={Bot} label="Allow creating agents" onSelect={() => void allowAgents(person, true)} />
        )}
        <DropdownMenuSeparator />
        <MenuItem
          icon={UserMinus}
          label="Remove from workspace"
          destructive
          onSelect={() => ask({ kind: "remove", person })}
        />
      </>
    );
  }

  const header = (columns: [string, string, string]) => (
    <div aria-hidden className={cn(PEOPLE_COLUMNS, "h-9 px-3 text-xs leading-[18px] text-muted-foreground")}>
      {columns.map((column) => (
        <span key={column}>{column}</span>
      ))}
    </div>
  );

  const alertOf = (target: Confirmation) => {
    if (target.kind === "revoke") {
      return {
        title: `Revoke the invite to ${target.invite.email}?`,
        description: "The link in the email stops working right away. You can invite this email again later.",
        confirmLabel: "Revoke invite",
        submittingLabel: "Revoking…",
        submittingText: `Revoking the invite to ${target.invite.email}…`,
      };
    }
    const first = firstName(target.person.name);
    switch (target.kind) {
      case "change-to-member":
        return {
          title: `Change ${target.person.name} to Member?`,
          description: `${first} will no longer invite or remove people, or see every Room in ${workspace.name}.`,
          confirmLabel: "Change to member",
          submittingLabel: "Changing…",
          submittingText: `Changing ${target.person.name} to Member…`,
        };
      case "remove":
        return {
          title: `Remove ${target.person.name} from ${workspace.name}?`,
          description: `${first} loses access to ${workspace.name} and its Rooms right away and is signed out of it. You can invite ${first} again later.`,
          confirmLabel: "Remove",
          submittingLabel: "Removing…",
          submittingText: `Removing ${target.person.name}…`,
        };
      default:
        // Not drawn in #123 (question 4 to the founder); it follows "Remove from workspace".
        return {
          title: `Leave ${workspace.name}?`,
          description: `You lose access to ${workspace.name} and its Rooms right away. An Owner can invite you again later.`,
          confirmLabel: "Leave workspace",
          submittingLabel: "Leaving…",
          submittingText: `Leaving ${workspace.name}…`,
        };
    }
  };
  const alert = confirming !== null && confirming.kind !== "make-owner" ? alertOf(confirming) : null;
  const promoting = confirming?.kind === "make-owner" ? confirming.person : null;

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      <WorkSidebar
        area="manage"
        user={user}
        workspace={workspace}
        onOpenWork={onOpenWork}
        onOpenManage={() => undefined}
        onSignOut={signOut}
        signingOut={signingOut}
        signOutError={signOutError}
      />
      <main className="min-w-0 flex-1 bg-background">
        <div className="flex flex-col gap-8 px-12 pt-10 pb-12">
          <header className="flex items-start gap-4">
            <div className="flex flex-1 flex-col gap-1">
              <h1 className="text-2xl leading-9 font-semibold">Members</h1>
              <p className="text-sm text-muted-foreground">
                People in {workspace.name} and the invites waiting for an answer.
              </p>
            </div>
            <Button onClick={() => setInviting(true)} disabled={members === null}>
              <UserPlus aria-hidden />
              Invite people
            </Button>
          </header>
          {error !== null && <Notice>{error}</Notice>}
          {members === null && error === null && <Skeleton className="h-40" />}
          {members !== null && (
            <>
              <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold">
                  People <span className="ml-1 font-normal text-muted-foreground">{members.members.length}</span>
                </h2>
                <div className="rounded-xl border border-border p-1">
                  {header(["Name", "Role", "Agents"])}
                  <ul aria-label="People">
                    {members.members.map((person) => (
                      <PersonRow
                        key={person.userId}
                        name={person.userId === user.id ? `${person.name} (you)` : person.name}
                        email={person.email}
                        role={person.role}
                        canCreateAgents={person.canCreateAgents}
                        busy={busy === person.userId}
                        menu={personMenu(person)}
                      />
                    ))}
                  </ul>
                </div>
              </section>
              {members.invites.length > 0 && (
                <section className="flex flex-col gap-3">
                  <h2 className="text-sm font-semibold">
                    Pending invites{" "}
                    <span className="ml-1 font-normal text-muted-foreground">{members.invites.length}</span>
                  </h2>
                  <div className="rounded-xl border border-border p-1">
                    {header(["Email", "Role", "Status"])}
                    <ul aria-label="Pending invites">
                      {members.invites.map((invite) => {
                        const expiresAt = Date.parse(invite.expiresAt);
                        const resent = resentAt[invite.id];
                        return (
                          <InviteRow
                            key={invite.id}
                            email={invite.email}
                            sent={
                              resent === undefined
                                ? `Invited by ${invite.inviterName} · ${ago(expiresAt - INVITE_DAYS * DAY, now)}`
                                : `Sent again by ${user.name} · ${ago(resent, now)}`
                            }
                            expiresIn={
                              invite.status === "expired"
                                ? null
                                : `Expires in ${count(Math.max(1, Math.ceil((expiresAt - now) / DAY)), "day")}`
                            }
                            busy={busy === invite.id}
                            menu={
                              <>
                                <MenuItem icon={RefreshCw} label="Resend invite" onSelect={() => void resend(invite)} />
                                <DropdownMenuSeparator />
                                <MenuItem
                                  icon={CircleX}
                                  label="Revoke invite"
                                  destructive
                                  onSelect={() => ask({ kind: "revoke", invite })}
                                />
                              </>
                            }
                          />
                        );
                      })}
                    </ul>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </main>
      {members !== null && (
        <InvitePeopleDialog
          open={inviting}
          onClose={() => setInviting(false)}
          workspaceName={workspace.name}
          memberEmails={members.members.map((person) => person.email.toLowerCase())}
          pendingEmails={members.invites.map((invite) => invite.email)}
          invite={invite}
          onInvited={() => void load()}
        />
      )}
      <InviteLinkDialog
        open={resentLink !== null}
        onClose={() => setResentLink(null)}
        links={resentLink === null ? [] : [resentLink]}
      />
      {/* pen.dev: "Make owner" confirms on Overlay / Dialog (Kind=Form) with the primary button, not as an alert. */}
      <FormDialog
        open={promoting !== null}
        onClose={() => setConfirming(null)}
        title={promoting ? `Make ${promoting.name} an Owner?` : ""}
        description={`Owners invite and remove people, decide who can create agents, and will see every Room in ${workspace.name}.`}
        submitLabel="Make owner"
        submittingText={promoting ? `Making ${firstName(promoting.name)} an Owner…` : ""}
        onSubmit={() => void confirm()}
        submitting={submitting}
        dirty={false}
        submitError={submitError}
      >
        {null}
      </FormDialog>
      <ConfirmDialog
        open={alert !== null}
        onClose={() => setConfirming(null)}
        title={alert?.title ?? ""}
        description={alert?.description ?? ""}
        confirmLabel={alert?.confirmLabel ?? ""}
        submittingLabel={alert?.submittingLabel ?? ""}
        submittingText={alert?.submittingText ?? ""}
        onConfirm={() => void confirm()}
        submitting={submitting}
        submitError={submitError}
      />
    </SidebarProvider>
  );
}

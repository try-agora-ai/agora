import type { MemberResponse, MembersResponse, MeResponse } from "@agora/contracts";
import { useCallback, useState } from "react";
import type { InviteOutcome } from "@/components/agora/invite-people-dialog.tsx";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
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
import { listMemory, useRemembered } from "@/lib/list-memory.ts";

export type Person = MemberResponse;
export type Invite = MembersResponse["invites"][number];

/** A change asked from a row's menu that waits for a confirmation. */
export type Confirmation =
  | {
      kind: "make-owner" | "make-manager" | "change-to-manager" | "change-to-member" | "remove" | "leave";
      person: Person;
    }
  | { kind: "revoke"; invite: Invite };

/** The role each change of role asks for (ADR-0107). */
const ROLE_OF = {
  "make-owner": "owner",
  "make-manager": "manager",
  "change-to-manager": "manager",
  "change-to-member": "member",
} as const;

export const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

type Options = {
  client: ApiClient;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The person left the workspace or stopped being an Owner: who they are has to be read again. */
  onOwnAccessChanged: () => void;
};

// #476: the people and the invites as they showed last, at once on the next visit, while it is read again.
const remembered = listMemory<MembersResponse>();

/**
 * The people and invites of the workspace, and the changes an Owner or a Manager makes to them: the requests to the API and what
 * each answer does to the lists. The Members page only draws it.
 */
export function useMembers({ client, user, workspace, failureText, onSignedOut, onOwnAccessChanged }: Options) {
  const [members, setMembers] = useRemembered(remembered);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [resentAt, setResentAt] = useState<Record<string, number>>({});
  const [resentLink, setResentLink] = useState<{ email: string; link: string } | null>(null);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchMembers(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setMembers(result.value);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );
  const load = reading.load;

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

  const update = (change: (current: MembersResponse) => MembersResponse) =>
    setMembers((current) => current && change(current));

  const replacePerson = (changed: Person) =>
    update((current) => ({
      ...current,
      members: current.members.map((person) => (person.userId === changed.userId ? changed : person)),
    }));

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
        // The old link stopped working: when the email did not go out, the new one is the only way in.
        if (sent.link !== null) setResentLink({ email: sent.invite.email, link: sent.link });
        update((current) => ({
          ...current,
          invites: current.invites.map((other) => (other.id === invite.id ? sent.invite : other)),
        }));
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
          : await changeWorkspaceRole(client, target.person.userId, ROLE_OF[target.kind]);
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
    // Leaving, or an Owner changing their own role, changes what this person may see: the session says how. An
    // Owner's own row offers Leave, not Remove, so only a change of role or leaving reaches here with themself.
    if (target.kind !== "revoke" && target.person.userId === user.id) {
      return onOwnAccessChanged();
    }
    if (target.kind === "revoke") {
      update((current) => ({
        ...current,
        invites: current.invites.filter((invite) => invite.id !== target.invite.id),
      }));
    } else if (target.kind === "remove") {
      update((current) => ({
        ...current,
        members: current.members.filter((person) => person.userId !== target.person.userId),
      }));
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

  return {
    members,
    error,
    busy,
    resentAt,
    resentLink,
    closeResentLink: () => setResentLink(null),
    confirming,
    submitting,
    submitError,
    ask,
    cancel: () => setConfirming(null),
    confirm,
    allowAgents,
    resend,
    invite,
    reload: reading.retry,
    pending: reading.pending,
  };
}

import { AcceptInviteBody, type InvitePreviewResponse, type MeResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import {
  InviteDetails,
  InviteEmailSent,
  InviteLoading,
  InviteRefused,
  InviteUnreachable,
  type Refusal,
} from "@/components/agora/invite-states.tsx";
import { type ApiClient, acceptInvite, previewInvite, type Refused } from "@/lib/api.ts";
import type { EmailLinkOutcome } from "./SignIn.tsx";

const REFUSALS = new Set<string>([
  "invite_expired",
  "invite_revoked",
  "invite_accepted",
  "invite_email_mismatch",
  "email_unverified",
  "already_in_workspace",
]);

type State =
  | { kind: "loading" }
  | { kind: "unreachable" }
  | { kind: "ready"; invite: InvitePreviewResponse; joining: boolean; failed: boolean }
  | { kind: "refused"; refusal: Refusal }
  | { kind: "email-sent" };

type Props = {
  client: ApiClient;
  user: MeResponse["user"];
  /** The token of the invite link, or `null` when the page was opened without one. */
  token: string | null;
  /** The person joined: their workspace opens. */
  onJoined: () => void;
  /** "Go to Agora": the invite is left behind. */
  onLeave: () => void;
  /** Ends the session, so the person can sign in with the invited address; resolves with a message on failure. */
  onSignOut: () => Promise<string | null>;
  onEmailLink: (email: string) => Promise<EmailLinkOutcome>;
};

const isRefusal = (code: string): code is Refusal => REFUSALS.has(code);

const refusalOf = (result: Refused | { ok: false; failure: string }): Refusal | null => {
  if (result.failure !== "refused" || !("code" in result)) return null;
  if (result.code === "not_found") return "invalid";
  return isRefusal(result.code) ? result.code : null;
};

/**
 * pen.dev: Auth / Accept invite (`accept-invite.pen`). The invited person, signed in, sees who invited them to which
 * workspace and joins only on "Join workspace". Each reason the link cannot be used has its own state.
 */
export function AcceptInvite({ client, user, token, onJoined, onLeave, onSignOut, onEmailLink }: Props) {
  const [state, setState] = useState<State>(
    token === null ? { kind: "refused", refusal: "invalid" } : { kind: "loading" },
  );
  const [leaving, setLeaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    if (token === null) return;
    let current = true;
    const controller = new AbortController();
    void previewInvite(client, token, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) setState({ kind: "ready", invite: result.value, joining: false, failed: false });
      else setState(refusalState(result));
    });
    return () => {
      current = false;
      controller.abort();
    };
  }, [client, token]);

  function refusalState(result: Refused | { ok: false; failure: string }): State {
    const refusal = refusalOf(result);
    return refusal === null ? { kind: "unreachable" } : { kind: "refused", refusal };
  }

  async function join(invite: InvitePreviewResponse) {
    if (token === null) return;
    // #1080: the same rule the API applies, so a blank name is refused without a round trip.
    const given = invite.nameRequired ? AcceptInviteBody.shape.name.safeParse(name) : undefined;
    if (given && (!given.success || given.data === undefined)) {
      setNameError("Enter your name.");
      return;
    }
    setNameError(null);
    setState({ kind: "ready", invite, joining: true, failed: false });
    const result = await acceptInvite(client, token, given?.data);
    if (result.ok) return onJoined();
    // A preview read before the screen knew the account had no name: ask it now instead of failing.
    if (result.failure === "refused" && "code" in result && result.code === "name_required") {
      setNameError("Enter your name.");
      return setState({ kind: "ready", invite: { ...invite, nameRequired: true }, joining: false, failed: false });
    }
    const refusal = refusalOf(result);
    setState(refusal === null ? { kind: "ready", invite, joining: false, failed: true } : { kind: "refused", refusal });
  }

  async function signOut() {
    setLeaving(true);
    setMessage(await onSignOut());
    setLeaving(false);
  }

  async function emailLink() {
    setLeaving(true);
    const outcome = await onEmailLink(user.email);
    setLeaving(false);
    if (outcome === "sent") setState({ kind: "email-sent" });
    else
      setMessage(
        outcome === "rate_limited"
          ? "Too many sign-in attempts. Wait a minute and try again."
          : "Couldn't send the link. Try again.",
      );
  }

  const leave = { onSignOut: () => void signOut(), leaving };

  switch (state.kind) {
    case "loading":
      return <InviteLoading />;
    case "unreachable":
      return <InviteUnreachable onLeave={onLeave} />;
    case "email-sent":
      return <InviteEmailSent email={user.email} {...leave} />;
    case "refused":
      return (
        <InviteRefused
          refusal={state.refusal}
          email={user.email}
          message={message}
          onLeave={onLeave}
          onEmailLink={() => void emailLink()}
          {...leave}
        />
      );
    case "ready":
      return (
        <InviteDetails
          invite={state.invite}
          email={user.email}
          joining={state.joining}
          failed={state.failed}
          message={message}
          name={name}
          onNameChange={setName}
          nameError={nameError}
          onJoin={() => void join(state.invite)}
          {...leave}
        />
      );
  }
}

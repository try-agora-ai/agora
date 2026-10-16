import type { InvitePreviewResponse, MeResponse } from "@agora/contracts";
import {
  Ban,
  CircleCheck,
  Hourglass,
  Link2Off,
  type LucideIcon,
  MailCheck,
  MailQuestion,
  Users,
  UserX,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Notice } from "@/components/agora/notice.tsx";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { type ApiClient, acceptInvite, previewInvite, type Refused } from "@/lib/api.ts";
import { initialsOf } from "@/lib/initials.ts";
import type { EmailLinkOutcome } from "./SignIn.tsx";

/** Why the link cannot be used, by the API's code (ADR-0011: the web decides by code, never by the text). */
type Refusal =
  | "invalid"
  | "invite_expired"
  | "invite_revoked"
  | "invite_accepted"
  | "invite_email_mismatch"
  | "email_unverified"
  | "already_in_workspace";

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

/** The page around each state: the wordmark, then the content (pen.dev: `accept-invite.pen`). */
function Page({ children, brand = true }: { children: ReactNode; brand?: boolean }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-112 flex-col justify-center gap-8 p-6">
      {brand && (
        <header className="flex flex-col gap-2 text-center">
          <p className="font-[Instrument_Serif] text-5xl">Agora</p>
          <p className="text-muted-foreground">People and agents working together.</p>
        </header>
      )}
      {children}
    </main>
  );
}

/** A state that ends the invite: the glyph in a circle, what happened and what to do. */
function Outcome({
  icon: Icon,
  title,
  text,
  children,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <Page>
      <div className="flex flex-col items-center gap-2 text-center">
        <span
          aria-hidden
          className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
        >
          <Icon className="size-5" />
        </span>
        <h1 className="mt-2 text-xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {children}
    </Page>
  );
}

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

  useEffect(() => {
    if (token === null) return;
    let current = true;
    void previewInvite(client, token).then((result) => {
      if (!current) return;
      if (result.ok) setState({ kind: "ready", invite: result.value, joining: false, failed: false });
      else setState(refusalState(result));
    });
    return () => {
      current = false;
    };
  }, [client, token]);

  function refusalState(result: Refused | { ok: false; failure: string }): State {
    const refusal = refusalOf(result);
    return refusal === null ? { kind: "unreachable" } : { kind: "refused", refusal };
  }

  async function join(invite: InvitePreviewResponse) {
    if (token === null) return;
    setState({ kind: "ready", invite, joining: true, failed: false });
    const result = await acceptInvite(client, token);
    if (result.ok) return onJoined();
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

  const failure = message !== null && <Notice>{message}</Notice>;
  const goToAgora = (label: string, primary = false) => (
    <Button size="lg" variant={primary ? "default" : "outline"} onClick={onLeave}>
      {label}
    </Button>
  );
  const signOutLink = (
    <Button variant="link" className="self-center" onClick={() => void signOut()} disabled={leaving}>
      Sign out
    </Button>
  );

  if (state.kind === "loading") {
    return (
      <Page brand={false}>
        <Skeleton className="h-60" />
      </Page>
    );
  }

  if (state.kind === "unreachable") {
    return (
      <Page>
        <Notice>Couldn't open the invite. Check your connection and try again.</Notice>
        {goToAgora("Go to Agora")}
      </Page>
    );
  }

  if (state.kind === "email-sent") {
    return (
      <Outcome
        icon={MailCheck}
        title="Check your email"
        text={`We sent a sign-in link to ${user.email}. It works once and expires in 10 minutes.`}
      >
        {signOutLink}
      </Outcome>
    );
  }

  if (state.kind === "refused") {
    switch (state.refusal) {
      case "invalid":
        return (
          <Outcome
            icon={Link2Off}
            title="This invite link isn't valid"
            text="The link may be incomplete. Open it again from the email, or ask the person who invited you for a new invite."
          >
            {goToAgora("Go to Agora")}
          </Outcome>
        );
      case "invite_expired":
        return (
          <Outcome
            icon={Hourglass}
            title="This invite has expired"
            text="Invites last 7 days. Ask the person who invited you to send it again."
          >
            {goToAgora("Go to Agora")}
          </Outcome>
        );
      case "invite_revoked":
        return (
          <Outcome
            icon={Ban}
            title="This invite was withdrawn"
            text="The invite is no longer valid. If you still need to join, ask an Owner of the workspace to invite you again."
          >
            {goToAgora("Go to Agora")}
          </Outcome>
        );
      case "invite_accepted":
        return (
          <Outcome
            icon={CircleCheck}
            title="This invite was already used"
            text="Each invite works once. If you joined the workspace, open it from Agora."
          >
            {goToAgora("Open Agora", true)}
          </Outcome>
        );
      case "already_in_workspace":
        // Not drawn in #123: #9 keeps a person in one workspace.
        return (
          <Outcome
            icon={Users}
            title="You're already in a workspace"
            text="Each person belongs to one workspace on Agora, and you already have one."
          >
            {goToAgora("Open Agora", true)}
          </Outcome>
        );
      case "invite_email_mismatch":
        return (
          <Outcome
            icon={UserX}
            title="This invite is for another email"
            text={`You're signed in as ${user.email}. Sign in with the email address the invite was sent to.`}
          >
            {failure}
            <Button size="lg" onClick={() => void signOut()} disabled={leaving}>
              Sign in with another account
            </Button>
          </Outcome>
        );
      case "email_unverified":
        return (
          <Outcome
            icon={MailQuestion}
            title="Confirm your email to join"
            text={`Your account didn't confirm ${user.email}. Sign in with an email link to confirm it, then join the workspace.`}
          >
            {failure}
            <Button size="lg" onClick={() => void emailLink()} disabled={leaving}>
              Email me a sign-in link
            </Button>
            {signOutLink}
          </Outcome>
        );
    }
  }

  const { invite, joining, failed } = state;
  return (
    <Page brand={false}>
      <div className="flex flex-col items-center gap-2 text-center">
        <span
          aria-hidden
          className="flex size-14 items-center justify-center rounded-2xl bg-secondary text-lg font-semibold"
        >
          {initialsOf(invite.workspaceName)}
        </span>
        <p className="mt-1 text-sm text-muted-foreground">{invite.inviterName} invited you to join</p>
        <h1 className="text-2xl font-semibold">{invite.workspaceName}</h1>
      </div>
      <dl className="flex flex-col gap-2 rounded-xl border border-border p-4 text-[13px]">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">You'll join as</dt>
          <dd>Member</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Signed in as</dt>
          <dd className="truncate">{user.email}</dd>
        </div>
      </dl>
      {failed && <Notice>{`Couldn't join ${invite.workspaceName}. Check your connection and try again.`}</Notice>}
      {failure}
      <div className="flex flex-col gap-3">
        <Button size="lg" onClick={() => void join(invite)} disabled={joining}>
          {joining && <Spinner aria-hidden="true" />}
          {joining ? "Joining…" : "Join workspace"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          You're not part of {invite.workspaceName} until you join.
        </p>
      </div>
      <p className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
        Not {user.email}?
        <Button variant="link" className="h-auto p-0 text-[13px]" onClick={() => void signOut()} disabled={leaving}>
          Sign out
        </Button>
      </p>
    </Page>
  );
}

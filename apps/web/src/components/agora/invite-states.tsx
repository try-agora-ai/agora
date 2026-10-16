import type { InvitePreviewResponse } from "@agora/contracts";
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
import type { ReactNode } from "react";
import { Notice } from "@/components/agora/notice.tsx";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { initialsOf } from "@/lib/initials.ts";

/** Why the link cannot be used, by the API's code (ADR-0011: the web decides by code, never by the text). */
export type Refusal =
  | "invalid"
  | "invite_expired"
  | "invite_revoked"
  | "invite_accepted"
  | "invite_email_mismatch"
  | "email_unverified"
  | "already_in_workspace";

/** The page around each state: the wordmark, then the content (pen.dev: `accept-invite.pen`). */
function InvitePage({ children, brand = true }: { children: ReactNode; brand?: boolean }) {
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
    <InvitePage>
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
    </InvitePage>
  );
}

export function InviteLoading() {
  return (
    <InvitePage brand={false}>
      <Skeleton className="h-60" />
    </InvitePage>
  );
}

const GoToAgora = ({ label, primary = false, onLeave }: { label: string; primary?: boolean; onLeave: () => void }) => (
  <Button size="lg" variant={primary ? "default" : "outline"} onClick={onLeave}>
    {label}
  </Button>
);

type SignOutProps = { onSignOut: () => void; leaving: boolean };

const SignOutLink = ({ onSignOut, leaving }: SignOutProps) => (
  <Button variant="link" className="self-center" onClick={onSignOut} disabled={leaving}>
    Sign out
  </Button>
);

export function InviteUnreachable({ onLeave }: { onLeave: () => void }) {
  return (
    <InvitePage>
      <Notice>Couldn't open the invite. Check your connection and try again.</Notice>
      <GoToAgora label="Go to Agora" onLeave={onLeave} />
    </InvitePage>
  );
}

export function InviteEmailSent({ email, ...signOut }: { email: string } & SignOutProps) {
  return (
    <Outcome
      icon={MailCheck}
      title="Check your email"
      text={`We sent a sign-in link to ${email}. It works once and expires in 10 minutes.`}
    >
      <SignOutLink {...signOut} />
    </Outcome>
  );
}

type RefusedProps = SignOutProps & {
  refusal: Refusal;
  /** The signed-in person's address. */
  email: string;
  /** Why the last sign-out or email link failed, if it did. */
  message: string | null;
  onLeave: () => void;
  onEmailLink: () => void;
};

/** One state per reason the link cannot be used. */
export function InviteRefused({ refusal, email, message, onLeave, onEmailLink, ...signOut }: RefusedProps) {
  const failure = message !== null && <Notice>{message}</Notice>;
  switch (refusal) {
    case "invalid":
      return (
        <Outcome
          icon={Link2Off}
          title="This invite link isn't valid"
          text="The link may be incomplete. Open it again from the email, or ask the person who invited you for a new invite."
        >
          <GoToAgora label="Go to Agora" onLeave={onLeave} />
        </Outcome>
      );
    case "invite_expired":
      return (
        <Outcome
          icon={Hourglass}
          title="This invite has expired"
          text="Invites last 7 days. Ask the person who invited you to send it again."
        >
          <GoToAgora label="Go to Agora" onLeave={onLeave} />
        </Outcome>
      );
    case "invite_revoked":
      return (
        <Outcome
          icon={Ban}
          title="This invite was withdrawn"
          text="The invite is no longer valid. If you still need to join, ask an Owner of the workspace to invite you again."
        >
          <GoToAgora label="Go to Agora" onLeave={onLeave} />
        </Outcome>
      );
    case "invite_accepted":
      return (
        <Outcome
          icon={CircleCheck}
          title="This invite was already used"
          text="Each invite works once. If you joined the workspace, open it from Agora."
        >
          <GoToAgora label="Open Agora" primary onLeave={onLeave} />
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
          <GoToAgora label="Open Agora" primary onLeave={onLeave} />
        </Outcome>
      );
    case "invite_email_mismatch":
      return (
        <Outcome
          icon={UserX}
          title="This invite is for another email"
          text={`You're signed in as ${email}. Sign in with the email address the invite was sent to.`}
        >
          {failure}
          <Button size="lg" onClick={signOut.onSignOut} disabled={signOut.leaving}>
            Sign in with another account
          </Button>
        </Outcome>
      );
    case "email_unverified":
      return (
        <Outcome
          icon={MailQuestion}
          title="Confirm your email to join"
          text={`Your account didn't confirm ${email}. Sign in with an email link to confirm it, then join the workspace.`}
        >
          {failure}
          <Button size="lg" onClick={onEmailLink} disabled={signOut.leaving}>
            Email me a sign-in link
          </Button>
          <SignOutLink {...signOut} />
        </Outcome>
      );
  }
}

type DetailsProps = SignOutProps & {
  invite: InvitePreviewResponse;
  email: string;
  joining: boolean;
  /** The last Join workspace did not reach the API. */
  failed: boolean;
  message: string | null;
  onJoin: () => void;
};

/** Who invited the person to which workspace, and Join workspace. */
export function InviteDetails({ invite, email, joining, failed, message, onJoin, ...signOut }: DetailsProps) {
  return (
    <InvitePage brand={false}>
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
          <dd className="truncate">{email}</dd>
        </div>
      </dl>
      {failed && <Notice>{`Couldn't join ${invite.workspaceName}. Check your connection and try again.`}</Notice>}
      {message !== null && <Notice>{message}</Notice>}
      <div className="flex flex-col gap-3">
        <Button size="lg" onClick={onJoin} disabled={joining}>
          {joining && <Spinner aria-hidden="true" />}
          {joining ? "Joining…" : "Join workspace"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          You're not part of {invite.workspaceName} until you join.
        </p>
      </div>
      <p className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
        Not {email}?
        <Button
          variant="link"
          className="h-auto p-0 text-[13px]"
          onClick={signOut.onSignOut}
          disabled={signOut.leaving}
        >
          Sign out
        </Button>
      </p>
    </InvitePage>
  );
}

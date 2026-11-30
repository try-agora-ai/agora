import type { SignUpState } from "@agora/contracts";
import { Ban, Hourglass, type LucideIcon, MailCheck, MailQuestion } from "lucide-react";
import { useState } from "react";
import { AuthHeader, AuthPage } from "@/components/agora/auth-page.tsx";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

type Refusal = Exclude<SignUpState["status"], "allowed">;

/** #1074 (ADR-0127): why the person cannot create a workspace, by the API's code (ADR-0011), as the API words it. */
const TEXTS: Record<Refusal, { title: string; text: string; icon: LucideIcon; waitlist: boolean }> = {
  signup_invite_required: {
    title: "Agora is invite-only for now",
    text: "Creating a workspace takes an invite. Join the waitlist and we will email you when yours is ready.",
    icon: MailQuestion,
    waitlist: true,
  },
  signup_invite_expired: {
    title: "Your invite has expired",
    text: "The invite for this address is no longer valid. Join the waitlist to ask for a new one.",
    icon: Hourglass,
    waitlist: true,
  },
  signup_invite_revoked: {
    title: "Your invite was withdrawn",
    text: "The invite for this address was withdrawn. Join the waitlist to ask for a new one.",
    icon: Ban,
    waitlist: true,
  },
  email_unverified: {
    title: "Confirm your email address",
    text: "Sign in with a sign-in link sent to this address to confirm it, then create your workspace.",
    icon: MailQuestion,
    waitlist: false,
  },
  // #1413 (ADR-0173): the web shows "You've been invited" instead; kept for an invite answered meanwhile.
  workspace_invite_pending: {
    title: "You were invited to a workspace",
    text: "Someone invited this address to their workspace. Open the link in your invite email to join it.",
    icon: MailCheck,
    waitlist: false,
  },
  trial_already_used: {
    title: "This address already had a free trial",
    text: "Each email address gets one free trial. Ask a teammate to invite you to their workspace.",
    icon: Hourglass,
    waitlist: false,
  },
};

type Props = {
  email: string;
  status: Refusal;
  waitlisted: boolean;
  /** Whether the API kept the request. */
  onJoinWaitlist: () => Promise<boolean>;
  /** Resolves with the message to show when the session could not be ended, or `null`. */
  onSignOut: () => Promise<string | null>;
};

/**
 * #1074 (ADR-0127): the first access of a person without a sign-up invite while sign-up is by invitation, instead of
 * "Create workspace": why, the waitlist, and the way in for someone invited to an existing workspace.
 */
export function InviteOnly({ email, status, waitlisted, onJoinWaitlist, onSignOut }: Props) {
  const [waiting, setWaiting] = useState(waitlisted);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { title, text, icon, waitlist } = TEXTS[status];

  async function join() {
    setPending(true);
    setMessage(null);
    const kept = await onJoinWaitlist();
    setPending(false);
    if (kept) setWaiting(true);
    else setMessage("Couldn't join the waitlist. Try again.");
  }

  async function signOut() {
    setPending(true);
    setMessage(await onSignOut());
    setPending(false);
  }

  return (
    <AuthPage>
      <AuthHeader title={title} icon={{ glyph: waiting ? MailCheck : icon, tone: waiting ? "accent" : "muted" }}>
        {text}
      </AuthHeader>
      {waitlist &&
        (waiting ? (
          <p className="text-13">You're on the waitlist. We'll email {email} when your invite is ready.</p>
        ) : (
          <Button className="h-10" onClick={() => void join()} disabled={pending} aria-busy={pending}>
            {pending && <Spinner aria-hidden="true" />}
            Join the waitlist
          </Button>
        ))}
      {message !== null && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
      <p className="text-13 text-muted-foreground">
        Invited to a workspace? Open the link in your invite email to join it.
      </p>
      <Button variant="link" className="self-start px-0" onClick={() => void signOut()} disabled={pending}>
        Sign out
      </Button>
    </AuthPage>
  );
}

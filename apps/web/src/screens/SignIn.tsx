import { EmailSignInBody, type SignInPeopleResponse } from "@agora/contracts";
import { Hourglass, Mail, MailCheck } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Notice } from "@/components/agora/notice.tsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SignInProvider } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";

const TOO_MANY = "Too many sign-in attempts. Wait a minute and try again.";

/** What the API's `error` parameter means to the person; any other code reads as a login that did not finish. */
const errorText: Record<string, string> = {
  access_denied: "Sign-in was cancelled. Choose an account to continue.",
  rate_limited: TOO_MANY,
};
const UNFINISHED = "Sign-in didn't finish. Try again.";
// Better Auth sends an emailed link that expired or was already used back with this code.
const EXPIRED_LINK = "INVALID_TOKEN";
// The lifetime of the emailed link, set in the identity adapter (`SIGN_IN_LINK_SECONDS`).
const LINK_MINUTES = 10;

/** How asking for an emailed link went. */
export type EmailLinkOutcome = "sent" | "rate_limited" | "failed";

type Props = {
  /** The `error` parameter the login came back with, if any. */
  error: string | null;
  onSignIn: (provider: SignInProvider) => void;
  /** Emails a sign-in link to the address. */
  onEmailLink: (email: string) => Promise<EmailLinkOutcome>;
  /** Pen.dev "From an invite": why the person is asked to sign in. */
  notice?: string;
  /** The address the last link went to, filled in on the expired-link page. */
  lastEmail?: string | null;
  /** People one can sign in as without a provider; only a local API offers any (#133). */
  people: SignInPeopleResponse["people"];
  onSignInAs: (userId: string) => void;
};

type Step = { kind: "form" } | { kind: "expired" } | { kind: "sent"; email: string };

/** The circle with the glyph above a heading (pen.dev: `sign-in.pen`, "Check your email" and "Link expired"). */
function StateIcon({ children, tone }: { children: ReactNode; tone: "accent" | "muted" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-12 items-center justify-center self-center rounded-full",
        tone === "accent" ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/**
 * pen.dev: Auth / Sign in (`sign-in.pen`). Google, Microsoft, or a link emailed to the address (#10). The email
 * field asks only where to send the link: there is no password.
 */
export function SignIn({ error, onSignIn, onEmailLink, notice, lastEmail, people, onSignInAs }: Props) {
  const fieldId = useId();
  const [step, setStep] = useState<Step>(error === EXPIRED_LINK ? { kind: "expired" } : { kind: "form" });
  const [email, setEmail] = useState(error === EXPIRED_LINK ? (lastEmail ?? "") : "");
  const [invalid, setInvalid] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(
    error === null || error === EXPIRED_LINK ? null : (errorText[error] ?? UNFINISHED),
  );

  async function send(address: string) {
    setSending(true);
    setFailure(null);
    const outcome = await onEmailLink(address);
    setSending(false);
    if (outcome === "sent") setStep({ kind: "sent", email: address });
    else setFailure(outcome === "rate_limited" ? TOO_MANY : "Couldn't send the link. Try again.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    // The same rule the API applies, so an incomplete address never leaves the page.
    const checked = EmailSignInBody.shape.email.safeParse(email);
    setInvalid(!checked.success);
    if (checked.success) void send(checked.data);
  }

  const brand = (
    <header className="flex flex-col gap-2 text-center">
      <h1 className="font-[Instrument_Serif] text-5xl">Agora</h1>
      <p className="text-muted-foreground">People and agents working together.</p>
    </header>
  );

  if (step.kind === "sent") {
    return (
      <main className="mx-auto flex min-h-screen max-w-108 flex-col justify-center gap-8 p-6">
        {brand}
        <div className="flex flex-col gap-2 text-center">
          <StateIcon tone="accent">
            <MailCheck className="size-5" />
          </StateIcon>
          <h2 className="mt-2 text-xl font-semibold">Check your email</h2>
          <p className="text-sm text-muted-foreground">
            We sent a sign-in link to {step.email}. It works once and expires in {LINK_MINUTES} minutes.
          </p>
        </div>
        <Button
          size="lg"
          variant="outline"
          onClick={() => {
            setEmail("");
            setStep({ kind: "form" });
          }}
        >
          Use a different email
        </Button>
        {failure !== null && <Notice>{failure}</Notice>}
        <p className="text-center text-[13px] text-muted-foreground">
          Didn't get it? Check your spam folder, or{" "}
          <Button
            variant="link"
            className="h-auto p-0 text-[13px]"
            disabled={sending}
            onClick={() => void send(step.email)}
          >
            resend the link
          </Button>
        </p>
      </main>
    );
  }

  const emailForm = (label: string) => (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fieldId} className="text-[13px] font-medium">
          Email
        </label>
        <Input
          id={fieldId}
          type="text"
          inputMode="email"
          autoComplete="email"
          placeholder="name@company.com"
          className="h-10"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${fieldId}-error` : undefined}
        />
        {invalid && (
          <p id={`${fieldId}-error`} className="text-xs text-destructive">
            Enter a full email address, like name@company.com.
          </p>
        )}
      </div>
      <Button type="submit" size="lg" disabled={sending}>
        {sending ? <Spinner aria-hidden="true" /> : <Mail aria-hidden />}
        {sending ? "Sending link…" : label}
      </Button>
    </form>
  );

  if (step.kind === "expired") {
    return (
      <main className="mx-auto flex min-h-screen max-w-108 flex-col justify-center gap-8 p-6">
        {brand}
        <div className="flex flex-col gap-2 text-center">
          <StateIcon tone="muted">
            <Hourglass className="size-5" />
          </StateIcon>
          <h2 className="mt-2 text-xl font-semibold">This sign-in link has expired</h2>
          <p className="text-sm text-muted-foreground">
            Sign-in links work once and expire after {LINK_MINUTES} minutes. Get a new one to continue.
          </p>
        </div>
        {failure !== null && <Notice>{failure}</Notice>}
        {emailForm("Email me a new link")}
        <Button variant="link" className="self-center" onClick={() => setStep({ kind: "form" })}>
          Back to sign in
        </Button>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-108 flex-col justify-center gap-8 p-6">
      {brand}
      {notice !== undefined && <Notice variant="info">{notice}</Notice>}
      {failure !== null && <Notice>{failure}</Notice>}
      <div className="flex flex-col gap-3">
        <Button size="lg" variant="outline" onClick={() => onSignIn("google")}>
          Continue with Google
        </Button>
        <Button size="lg" variant="outline" onClick={() => onSignIn("microsoft")}>
          Continue with Microsoft
        </Button>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      {emailForm("Email me a sign-in link")}
      {people.length > 0 && (
        <section aria-labelledby="sign-in-as" className="flex flex-col gap-2 border-t pt-6">
          <h2 id="sign-in-as" className="text-sm text-muted-foreground">
            Sign in as…
          </h2>
          {people.map((person) => (
            <Button
              key={person.id}
              variant="ghost"
              className="h-auto flex-col items-start gap-0 py-2"
              onClick={() => onSignInAs(person.id)}
            >
              <span>{person.name}</span>
              <span className="text-xs text-muted-foreground">
                {person.workspaceName ?? "No workspace"} · {person.email}
              </span>
            </Button>
          ))}
        </section>
      )}
    </main>
  );
}

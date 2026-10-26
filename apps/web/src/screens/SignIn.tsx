import { EmailSignInBody, type SignInPeopleResponse } from "@agora/contracts";
import { Hourglass, Mail, MailCheck } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import googleButton from "@/assets/brand/google-signin-light-square.svg";
import microsoftButton from "@/assets/brand/ms-symbollockup_signin_light.svg";
import { AuthHeader, AuthPage } from "@/components/agora/auth-page.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SignInProvider } from "@/lib/api.ts";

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

/**
 * Each brand's sign-in button, to the letter of its guidelines (#488, the founder's call): the button the brand itself
 * publishes, label drawn as vectors, so it reads the same on any system without the brand's font (Segoe UI ships only
 * with Windows and cannot be bundled). The files are the brands' own, byte for byte, at the size they drew them; their
 * SHA-256 is checked in e2e/sign-in-page.spec.ts.
 * - Google: "Theme=Light, Show text=Yes, Shape=Square, Platform=Android+Web.svg" of
 *   https://developers.google.com/static/identity/images/signin-assets.zip (https://developers.google.com/identity/branding-guidelines).
 * - Microsoft: https://learn.microsoft.com/en-us/entra/identity-platform/media/howto-add-branding-in-apps/ms-symbollockup_signin_light.svg
 *   (https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps).
 */
const PROVIDERS = [
  // `corner`: the asset's own, so the focus ring follows the outline the brand drew.
  { id: "google", label: "Sign in with Google", asset: googleButton, corner: "rounded-[4px]" },
  { id: "microsoft", label: "Sign in with Microsoft", asset: microsoftButton, corner: "rounded-none" },
] as const satisfies readonly { id: SignInProvider; label: string; asset: string; corner: string }[];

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

/**
 * pen.dev: Auth / Sign in (`design/170-sign-in-brand/sign-in.pen`), on the brand page. Google, Microsoft, or a link
 * emailed to the address (#10). The email field asks only where to send the link: there is no password.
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

  if (step.kind === "sent") {
    return (
      <AuthPage>
        <AuthHeader title="Check your email" icon={{ glyph: MailCheck, tone: "accent" }}>
          We sent a sign-in link to {step.email}. It works once and expires in {LINK_MINUTES} minutes.
        </AuthHeader>
        <Button
          className="h-10"
          variant="outline"
          onClick={() => {
            setEmail("");
            setStep({ kind: "form" });
          }}
        >
          Use a different email
        </Button>
        {failure !== null && <Notice>{failure}</Notice>}
        {/* pen.dev "Check your email · 390": the link takes its own line on a narrow screen. */}
        <p className="flex flex-col items-start gap-2 text-13 text-muted-foreground md:block">
          Didn't get it? Check your spam folder, or{" "}
          <Button
            variant="link"
            className="h-auto p-0 text-13"
            disabled={sending}
            onClick={() => void send(step.email)}
          >
            resend the link
          </Button>
        </p>
      </AuthPage>
    );
  }

  const emailForm = (label: string) => (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fieldId} className="text-13 font-medium">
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
      {/* The fill reaches the transparent border, so its edges meet the field's and the outlined buttons' borders. */}
      <Button type="submit" className="h-10 bg-clip-border" disabled={sending}>
        {sending ? <Spinner aria-hidden="true" /> : <Mail aria-hidden />}
        {sending ? "Sending link…" : label}
      </Button>
    </form>
  );

  if (step.kind === "expired") {
    return (
      <AuthPage>
        <AuthHeader title="This sign-in link has expired" icon={{ glyph: Hourglass, tone: "muted" }}>
          Sign-in links work once and expire after {LINK_MINUTES} minutes. Get a new one to continue.
        </AuthHeader>
        {failure !== null && <Notice>{failure}</Notice>}
        {emailForm("Email me a new link")}
        <Button variant="link" className="self-center" onClick={() => setStep({ kind: "form" })}>
          Back to sign in
        </Button>
      </AuthPage>
    );
  }

  return (
    <AuthPage>
      <AuthHeader title="Welcome to Agora">Sign in to work with your team and its agents.</AuthHeader>
      {notice !== undefined && <Notice variant="info">{notice}</Notice>}
      {failure !== null && <Notice>{failure}</Notice>}
      <div className="flex flex-col gap-3">
        {PROVIDERS.map((provider) => (
          // The asset draws neither hover nor focus: the hover dims it as a whole, without touching its colours, and
          // the focus is the app's ring.
          <button
            key={provider.id}
            type="button"
            className={`self-start transition-[filter] outline-none select-none hover:brightness-95 focus-visible:ring-3 focus-visible:ring-ring/50 ${provider.corner}`}
            onClick={() => onSignIn(provider.id)}
          >
            <img src={provider.asset} alt="" aria-hidden="true" className="block max-w-none" />
            <span className="sr-only">{provider.label}</span>
          </button>
        ))}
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
              // The hover fill reaches the transparent border, so it spans the column like the controls above.
              className="h-auto flex-col items-start gap-0 bg-clip-border py-2"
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
    </AuthPage>
  );
}

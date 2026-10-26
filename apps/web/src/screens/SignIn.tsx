import { EmailSignInBody, type SignInPeopleResponse } from "@agora/contracts";
import { Hourglass, Mail, MailCheck } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import googleLogo from "@/assets/brand/google-g-logo.svg";
// Not inlined like a small file would be: both marks are files, the same way.
import microsoftLogo from "@/assets/brand/microsoft-logo.svg?no-inline";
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
 * Each brand's sign-in button, to the letter of its guidelines (#488, the founder's call): the label they allow, their
 * official mark, font, colours, border, height and spacing, even where that sets the two apart from each other and
 * from the page. Google: the light, square, Android + Web button of `signin-assets.zip`, 40 px high with 4 px corners,
 * a 1 px #747775 stroke inside, the 20 px "G" 12 px from the edge and 10 px before Google Sans Medium 14/20 in
 * #1F1F1F. Microsoft: the light redlines, 41 px high, square, a 1 px #8C8C8C border, the 19 px logo 12 px inside it
 * and 12 px before Segoe UI 15 px at 600 in #5E5E5E. Both keep the label at the mark, as the brands draw it, and the
 * app's focus ring. The marks are the kits' SVGs with only the viewBox cropped to the mark, and Google's button frame
 * dropped; no path or colour was touched. Google's guidelines forbid the old four-colour "G": its current one is the
 * gradient.
 */
const PROVIDERS = [
  {
    id: "google",
    label: "Sign in with Google",
    logo: googleLogo,
    look: "h-10 gap-2.5 rounded-[4px] border-[#747775] px-[11px] font-google text-sm leading-5 font-medium text-[color:#1F1F1F] hover:bg-[color-mix(in_srgb,#fff,#1F1F1F_8%)]",
    mark: "size-5",
  },
  {
    id: "microsoft",
    label: "Sign in with Microsoft",
    logo: microsoftLogo,
    look: "h-[41px] gap-3 rounded-none border-[#8C8C8C] px-3 font-microsoft text-[length:var(--microsoft-sign-in-text)] font-semibold text-[color:#5E5E5E] hover:bg-[color-mix(in_srgb,#fff,#5E5E5E_8%)]",
    mark: "size-[19px]",
  },
] as const satisfies readonly { id: SignInProvider; label: string; logo: string; look: string; mark: string }[];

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
          <button
            key={provider.id}
            type="button"
            className={`flex items-center border bg-white whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 ${provider.look}`}
            onClick={() => onSignIn(provider.id)}
          >
            <img src={provider.logo} alt="" className={`shrink-0 ${provider.mark}`} />
            {provider.label}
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

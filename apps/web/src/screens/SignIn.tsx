import { Button } from "@/components/ui/button";
import type { SignInProvider } from "@/lib/api.ts";

/** What the API's `error` parameter means to the person; any other code reads as a login that did not finish. */
const errorText: Record<string, string> = {
  access_denied: "Sign-in was cancelled. Choose an account to continue.",
  rate_limited: "Too many sign-in attempts. Wait a minute and try again.",
};
const UNFINISHED = "Sign-in didn't finish. Try again.";

type Props = {
  /** The `error` parameter the login came back with, if any. */
  error: string | null;
  onSignIn: (provider: SignInProvider) => void;
};

/** The only way in: Google or Microsoft. No email or password field (#9). */
export function SignIn({ error, onSignIn }: Props) {
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-8 p-6">
      <header className="flex flex-col gap-2 text-center">
        <h1 className="font-[Instrument_Serif] text-5xl">Agora</h1>
        <p className="text-muted-foreground">People and agents working together.</p>
      </header>
      {error !== null && (
        <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
          {errorText[error] ?? UNFINISHED}
        </p>
      )}
      <div className="flex flex-col gap-3">
        <Button size="lg" variant="outline" onClick={() => onSignIn("google")}>
          Continue with Google
        </Button>
        <Button size="lg" variant="outline" onClick={() => onSignIn("microsoft")}>
          Continue with Microsoft
        </Button>
      </div>
    </main>
  );
}
